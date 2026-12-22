import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { activityScopeSchema, functionAppResourceId } from '../lib/activity-scope';
import { ArmClient } from '../lib/client';
import { spec } from '../spec';
import {
  type LifecycleEvent,
  lifecycleEventId,
  lifecycleEventSchema,
  lifecycleOperations
} from './event-schemas';

const OVERLAP_MS = 60 * 60 * 1000;
const MAX_WINDOW_ADVANCE_MS = 24 * OVERLAP_MS;
const MAX_RECOVERY_MS = 7 * MAX_WINDOW_ADVANCE_MS;
const PAGE_BUDGET = 8;
const MAX_SEEN = 4096;

let selectionSchema = z.object({
  appName: activityScopeSchema.shape.appName.meta({
    title: 'Function app name',
    description:
      'A function app in the configured resource group. Use List Function Apps to find its name.'
  })
});

let stateSchema = z.object({
  resourceId: z.string().min(1),
  startedAt: z.int().nonnegative(),
  checkpoint: z.int().nonnegative(),
  seen: z.array(seenEntrySchema).max(MAX_SEEN)
});

let localizedValueSchema = z.object({ value: z.string().optional() });
let logPageSchema = z.object({
  value: z.array(
    z.object({
      operationName: localizedValueSchema.optional(),
      status: localizedValueSchema.optional(),
      eventDataId: z.string().optional(),
      eventTimestamp: z.string().optional(),
      resourceId: z.string().optional(),
      correlationId: z.string().optional()
    })
  ),
  nextLink: z.string().optional()
});

let appSchema = z.object({ id: z.string(), kind: z.string() });

let invalidPage = () =>
  createApiServiceError(
    'Azure returned a repeated Activity Log page or exceeded the polling page limit.',
    {
      reason: 'azure_functions_activity_page_limit'
    }
  );

export let activityLogEvents = triggerGroup(spec, {
  key: 'function_app_activity',
  name: 'Function App Lifecycle',
  description:
    'Checks Azure Activity Log for successful start, stop, and restart actions on a function app.',
  selectionSchema,
  eventSchema: lifecycleEventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let scope = parseWithServiceError(
        activityScopeSchema,
        { ...ctx.config, appName: ctx.input.selection?.appName },
        'Select a function app in a valid Azure subscription and resource group.',
        { reason: 'azure_functions_activity_scope_invalid' }
      );
      let client = new ArmClient({ ...scope, token: ctx.auth.token });
      let resourceId = functionAppResourceId(scope).toLowerCase();
      let now = Date.now();
      let saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved function app Activity Log checkpoint is invalid.',
              { reason: 'azure_functions_activity_state_invalid' }
            );
      if (!saved || saved.resourceId !== resourceId) {
        let app = parseWithServiceError(
          appSchema,
          await client.getFunctionApp(scope.appName),
          'Azure did not return the selected function app.'
        );
        let kinds = app.kind
          .toLowerCase()
          .split(',')
          .map(kind => kind.trim());
        if (
          app.id.toLowerCase() !== resourceId ||
          !kinds.includes('functionapp') ||
          kinds.includes('workflowapp')
        ) {
          throw createApiServiceError(
            'The selected resource is not a function app in this resource group.',
            {
              reason: 'azure_functions_activity_app_mismatch'
            }
          );
        }
        return {
          events: [],
          updatedState: { resourceId, startedAt: now, checkpoint: now, seen: [] }
        };
      }

      let { startedAt, checkpoint } = saved;
      if (startedAt > checkpoint || checkpoint > now) {
        throw createApiServiceError(
          'The saved function app Activity Log checkpoint is outside the polling window.',
          {
            reason: 'azure_functions_activity_state_invalid'
          }
        );
      }

      // Azure indexes management events after they occur. Reread an hour and
      // retain the IDs until they're outside the overlapping window.
      let floor = now - MAX_RECOVERY_MS;
      if (checkpoint < floor) {
        ctx.warn({
          reason: 'azure_functions_activity_history_limit',
          message:
            'Only the last seven days of function app Activity Log can be recovered after an interruption.'
        });
      }
      let from = Math.max(startedAt, checkpoint - OVERLAP_MS, floor);
      let through = Math.min(now, Math.max(checkpoint, from) + MAX_WINDOW_ADVANCE_MS);
      let query = { from: new Date(from).toISOString(), to: new Date(through).toISOString() };
      let events: { payload: LifecycleEvent; idempotencyKey: string }[] = [];
      let seen = new Map(
        saved.seen.filter(entry => entry.at >= from).map(entry => [entry.key, entry.at])
      );
      let nextLink: string | undefined;
      let tokens = new Set<string>();

      for (let page = 0; page < PAGE_BUDGET; page++) {
        let result = parseWithServiceError(
          logPageSchema,
          await client.listAppActivityLogPage(scope.appName, { ...query, nextLink }),
          'Azure returned an invalid function app Activity Log page.',
          { reason: 'azure_functions_activity_invalid_page' }
        );
        for (let record of result.value) {
          let operationName = record.operationName?.value;
          let operation = operationName?.toLowerCase();
          if (!operation || !Object.hasOwn(lifecycleOperations, operation)) continue;
          if (
            record.status?.value?.toLowerCase() !== 'succeeded' ||
            (record.resourceId && record.resourceId.toLowerCase() !== resourceId)
          )
            continue;

          let payload = parseWithServiceError(
            lifecycleEventSchema,
            {
              ...scope,
              eventId: record.eventDataId,
              resourceId: record.resourceId,
              eventTimestamp: record.eventTimestamp,
              correlationId: record.correlationId,
              operationName,
              action: lifecycleOperations[operation as keyof typeof lifecycleOperations]
            },
            'Azure returned invalid lifecycle event data.',
            { reason: 'azure_functions_activity_invalid_event' }
          );
          let at = Date.parse(payload.eventTimestamp);
          if (at < from || at > through) continue;
          let idempotencyKey = lifecycleEventId(payload);
          let key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, at);
          events.push({ payload, idempotencyKey });
        }
        nextLink = result.nextLink || undefined;
        if (!nextLink) break;
        assertNewPageToken(tokens, nextLink, invalidPage);
        if (page === PAGE_BUDGET - 1) throw invalidPage();
      }

      return {
        events,
        updatedState: {
          resourceId,
          startedAt,
          checkpoint: through,
          seen: pruneSeenEntries(
            [...seen].map(([key, at]) => ({ key, at })),
            {
              cutoff: through - OVERLAP_MS,
              maxEntries: MAX_SEEN,
              onOverflow: () =>
                ctx.warn({
                  reason: 'azure_functions_activity_dedup_limit',
                  message:
                    'The Activity Log overlap contained more lifecycle events than can be remembered.'
                })
            }
          )
        }
      };
    }
  })
  // Polls use the selected app and deliver to the polling connection only.
  .routingMatchers(async ctx => [
    {
      subscriptionId: ctx.config.subscriptionId.toLowerCase(),
      resourceGroupName: ctx.config.resourceGroupName.toLowerCase()
    }
  ])
  .build();
