import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { TablesClient } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  kind: z.enum(['table', 'time_series']).describe('The type of Nasdaq Data Link resource.'),
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]+\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/)
    .describe('Data Link code such as ZACKS/FC for a table or FRED/T10Y2Y for a time series.')
});
const eventSchema = selectionSchema.extend({
  name: z.string(),
  refreshedAt: z.string(),
  newestAvailableDate: z.string().nullable()
});
const stateSchema = selectionSchema.extend({ lastRefresh: z.number().int().nullable() });
const eventId = (kind: string, code: string, refreshedAt: string) =>
  `${kind}:${code}:${refreshedAt}`;

export let dataLinkRefreshes = triggerGroup(spec, {
  key: 'data_link_refreshes',
  name: 'Data Link Refreshes',
  description: 'Watch when Nasdaq Data Link refreshes a selected table or time series.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let selection = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Nasdaq Data Link table or time-series code.'
      );
      let { kind, code } = selection;
      code = code.toUpperCase();
      let previous =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Nasdaq polling state.'
            );
      if (previous && (previous.kind !== kind || previous.code !== code))
        throw createApiServiceError('The Nasdaq polling state belongs to another resource.');

      let client = new TablesClient({
        apiKey: ctx.auth.token,
        authMethod: ctx.auth.authMethod
      });
      let resource = await client.getRefreshMetadata(kind, code);
      if (resource.code.toUpperCase() !== code)
        throw createApiServiceError(
          'Nasdaq returned metadata for a different Data Link resource.'
        );
      let timestamp = resource.refreshedAt;
      if (timestamp === null) {
        return { events: [], updatedState: previous ?? { kind, code, lastRefresh: null } };
      }

      // The time-series API also uses "YYYY-MM-DD HH:mm:ss UTC".
      let at = Date.parse(
        timestamp.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d+)?) UTC$/, '$1T$2Z')
      );
      if (!Number.isFinite(at))
        throw createApiServiceError('Nasdaq returned an invalid refresh timestamp.');
      if (previous?.lastRefresh != null && at <= previous.lastRefresh) return { events: [] };
      let refreshedAt = new Date(at).toISOString();
      return {
        events: previous
          ? [
              {
                idempotencyKey: eventId(kind, code, refreshedAt),
                payload: {
                  kind,
                  code,
                  name: resource.name,
                  newestAvailableDate: resource.newestAvailableDate,
                  refreshedAt
                }
              }
            ]
          : [],
        updatedState: { kind, code, lastRefresh: at }
      };
    }
  })
  .routingMatchers(async () => []) // Polls use the current Data Link connection and selection.
  .build();

export let dataLinkRefreshed = SlateTrigger.create(spec, {
  key: 'data_link_refreshed',
  name: 'Data Link Resource Refreshed',
  description: 'Runs when Nasdaq reports a newer refresh for the selected Data Link resource.'
})
  .triggerGroup(dataLinkRefreshes)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['kind', 'code'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'data_link.refreshed',
    id: eventId(input.kind, input.code, input.refreshedAt),
    output: input
  }))
  .build();
