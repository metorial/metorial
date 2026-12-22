import {
  anyOf,
  buildApiServiceError,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { GtmClient } from '../lib/client';
import { gtmContainerReadScopes, requireGtmScopes } from '../scopes';
import { spec } from '../spec';

const numericId = z.string().regex(/^\d+$/).max(64);
const selectionSchema = z.object({
  accountId: numericId.meta({
    title: 'Tag Manager account ID',
    description: 'Find the account ID with List Accounts & Containers.'
  }),
  containerId: numericId.meta({
    title: 'Tag Manager container ID',
    description: 'Find the numeric container ID with List Accounts & Containers.'
  })
});
const liveVersionSchema = selectionSchema.extend({
  containerVersionId: numericId,
  name: z.string().optional(),
  tagManagerUrl: z.string().optional(),
  deleted: z.boolean().optional()
});
const stateSchema = selectionSchema.extend({
  versionId: numericId,
  startedAt: z.int().nonnegative(),
  sequence: z.int().nonnegative()
});
const outputSchema = selectionSchema.extend({
  previousVersionId: numericId,
  versionId: numericId,
  name: z.string().optional(),
  tagManagerUrl: z.string().optional()
});
const eventSchema = outputSchema.extend({
  kind: z.literal('live_version_changed'),
  startedAt: z.int().nonnegative(),
  sequence: z.int().positive()
});
const eventId = (event: z.infer<typeof eventSchema>) =>
  `gtm:${event.accountId}:${event.containerId}:${event.startedAt}:${event.sequence}:${event.previousVersionId}:${event.versionId}`;

export const liveContainerVersion = triggerGroup(spec, {
  key: 'live_container_version',
  name: 'Live Container Version',
  description: 'Watches the currently published version of a Tag Manager container.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ctx => [
    { credential: seenEntryKey(ctx.auth.refreshToken ?? ctx.auth.token) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      requireGtmScopes(ctx.auth, 'read live container version', gtmContainerReadScopes);
      const { accountId, containerId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a valid Tag Manager account and container.'
      );
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The live container version checkpoint is invalid.'
            );
      const client = new GtmClient(ctx.auth.token);
      const response = await client.getLiveVersion(accountId, containerId).catch(error => {
        throw buildApiServiceError(error, {
          providerLabel: 'Google Tag Manager',
          reason: 'google_tag_manager_live_version_failed',
          operation: 'read live container version'
        });
      });
      const live = parseWithServiceError(
        liveVersionSchema,
        response,
        'Google returned an invalid live container version.'
      );
      if (live.accountId !== accountId || live.containerId !== containerId || live.deleted) {
        throw createApiServiceError(
          'Google did not return a live version of the selected container.'
        );
      }

      const versionId = live.containerVersionId;
      if (!saved || saved.accountId !== accountId || saved.containerId !== containerId) {
        return {
          events: [],
          updatedState: {
            accountId,
            containerId,
            versionId,
            startedAt: Date.now(),
            sequence: 0
          }
        };
      }
      if (saved.versionId === versionId) return { events: [] };
      const payload = {
        kind: 'live_version_changed' as const,
        accountId,
        containerId,
        previousVersionId: saved.versionId,
        versionId,
        name: live.name,
        tagManagerUrl: live.tagManagerUrl,
        startedAt: saved.startedAt,
        sequence: saved.sequence + 1
      };
      return {
        events: [{ payload, idempotencyKey: eventId(payload) }],
        updatedState: { ...saved, versionId, sequence: payload.sequence }
      };
    }
  })
  .build();

export const liveVersionChanged = SlateTrigger.create(spec, {
  key: 'live_version_changed',
  name: 'Live Version Changed',
  description:
    'Reports when a different container version becomes live, including an observed rollback.'
})
  .triggerGroup(liveContainerVersion)
  .scopes(anyOf(...gtmContainerReadScopes))
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['accountId', 'containerId', 'versionId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'container.live_version.changed',
    id: eventId(input),
    output: outputSchema.parse(input)
  }))
  .build();
