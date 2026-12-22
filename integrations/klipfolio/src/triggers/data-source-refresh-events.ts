import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().regex(/^[A-Za-z0-9_-]+$/);
const date = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();
const selectionSchema = z.object({
  instanceId: id.describe(
    'Data source instance ID. Use List Data Source Instances to find it.'
  ),
  clientId: id
    .optional()
    .describe('Client ID for a client-managed instance. Use List Clients to find it.')
});
const rowSchema = z.object({
  id,
  datasource_id: id,
  datasource_name: z.string().nullish(),
  date_last_refresh: date.nullish(),
  refresh_fail_count: count
});
const outputSchema = z.object({
  instanceId: id,
  clientId: id.nullable(),
  dataSourceId: id,
  dataSourceName: z.string().nullable(),
  lastRefreshAt: date.nullable(),
  failureCount: count
});
const eventSchema = outputSchema.extend({
  eventId: z.string().min(1),
  observation: z.enum(['refreshed', 'failure_observed'])
});
const checkpoint = outputSchema.pick({
  instanceId: true,
  clientId: true,
  dataSourceId: true,
  lastRefreshAt: true,
  failureCount: true
});

// https://apidocs.klipfolio.com/reference/data-source-instances
export const dataSourceRefreshEvents = triggerGroup(spec, {
  key: 'data_source_refreshes',
  name: 'Data Source Refreshes',
  description: 'Watch refresh information for a selected Klipfolio data source instance.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth }) => {
    const profile = parseWithServiceError(
      z.object({ id: z.string().min(1) }),
      await new Client({ token: auth.token }).getProfile(),
      'Invalid Klipfolio profile.'
    );
    return [{ userId: profile.id }];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { instanceId, clientId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Klipfolio data source instance.'
      );
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Klipfolio refresh checkpoint.'
            );
      const client = new Client({ token: ctx.auth.token });
      const row = parseWithServiceError(
        rowSchema,
        await client.getDatasourceInstance(instanceId, clientId),
        'Invalid Klipfolio data source instance.'
      );
      if (row.id !== instanceId)
        throw createApiServiceError('Klipfolio returned a different data source instance.');
      const updatedState = {
        instanceId,
        clientId: clientId ?? null,
        dataSourceId: row.datasource_id,
        lastRefreshAt: row.date_last_refresh ?? null,
        failureCount: row.refresh_fail_count
      };
      if (!previous) return { events: [], updatedState };
      if (
        previous.instanceId !== instanceId ||
        previous.clientId !== updatedState.clientId ||
        previous.dataSourceId !== updatedState.dataSourceId
      )
        throw createApiServiceError(
          'The Klipfolio refresh checkpoint belongs to a different instance.'
        );

      const last = previous.lastRefreshAt
        ? Date.parse(previous.lastRefreshAt)
        : Number.NEGATIVE_INFINITY;
      const now = updatedState.lastRefreshAt
        ? Date.parse(updatedState.lastRefreshAt)
        : Number.NEGATIVE_INFINITY;
      if (now < last) return { events: [] };
      const observation =
        updatedState.failureCount > previous.failureCount ||
        (updatedState.failureCount > 0 && now > last)
          ? 'failure_observed'
          : updatedState.failureCount === 0 && now > last
            ? 'refreshed'
            : null;
      if (!observation) return { events: [], updatedState };

      const eventId = JSON.stringify([
        updatedState.clientId,
        instanceId,
        updatedState.lastRefreshAt,
        updatedState.failureCount,
        observation
      ]);
      return {
        events: [
          {
            idempotencyKey: eventId,
            payload: {
              ...updatedState,
              eventId,
              observation,
              dataSourceName: row.datasource_name ?? null
            }
          }
        ],
        updatedState
      };
    }
  })
  .build();

const refreshTrigger = (
  observation: z.infer<typeof eventSchema>['observation'],
  key: string,
  name: string
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(dataSourceRefreshEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['instanceId', 'dataSourceId', 'clientId'])
    .matches(value => {
      const parsed = eventSchema.safeParse(value);
      return parsed.success && parsed.data.observation === observation;
    })
    .map(async ({ input: { eventId, observation: _, ...output } }) => ({
      type: `data_source_refresh.${observation}`,
      id: eventId,
      output
    }))
    .build();

export const dataSourceRefreshTriggers = [
  refreshTrigger('refreshed', 'data_source_refreshed', 'Data Source Refreshed'),
  refreshTrigger(
    'failure_observed',
    'data_source_refresh_failure_observed',
    'Data Source Refresh Failure Observed'
  )
];
