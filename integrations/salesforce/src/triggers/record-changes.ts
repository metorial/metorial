import {
  anyOf,
  getApiErrorResponseWithBody,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createSalesforceClient } from '../lib/client';
import { flattenSalesforceErrorResponse, salesforceServiceError } from '../lib/errors';
import { spec } from '../spec';

const selectionSchema = z.object({
  objectType: z
    .enum(['Account', 'Contact', 'Lead', 'Opportunity'])
    .describe('Salesforce object to watch.')
});
const id = z.string().regex(/^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/);
const stamp = z
  .string()
  .transform(value => value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
  .pipe(z.iso.datetime({ offset: true }))
  .transform(value => new Date(value).toISOString());
const identitySchema = z.object({ organization_id: id, user_id: id });
const eventSchema = z.object({
  objectType: selectionSchema.shape.objectType,
  organizationId: id,
  recordId: id,
  name: z.string().nullable(),
  systemModifiedAt: z.iso.datetime()
});
type Event = z.infer<typeof eventSchema>;
const minuteMs = 60_000;
const maxUpdatedIds = 600_000;
const updatesSchema = z.object({
  ids: z.array(id).max(maxUpdatedIds),
  latestDateCovered: stamp
});
const recordSchema = z.object({ Id: id, Name: z.string().nullish(), SystemModstamp: stamp });
const stateSchema = z.object({
  version: z.literal(1),
  objectType: selectionSchema.shape.objectType,
  organizationId: id,
  userId: id,
  minute: z.number().int().nonnegative(),
  coverageOffsetMs: z
    .number()
    .int()
    .min(1)
    .max(minuteMs - 1)
    .optional(),
  // When set, resume the one-minute window starting at `minute`.
  afterId: id.optional()
});
const maxWindowMinutes = 60;
const maxAgeMinutes = 30 * 24 * 60;
const maxIdsPerPoll = 1_000;
const batchSize = 200;
const iso = (minute: number) => new Date(minute * minuteMs).toISOString();
const eventId = (e: Event) =>
  JSON.stringify([e.organizationId, e.objectType, e.recordId, e.systemModifiedAt]);

const identify = async (client: ReturnType<typeof createSalesforceClient>) => {
  const identity = parseWithServiceError(
    identitySchema,
    await client.getUserInfo(),
    'Salesforce did not return valid organization and user IDs.'
  );
  return { organizationId: identity.organization_id, userId: identity.user_id };
};

const readWindow = async (
  client: ReturnType<typeof createSalesforceClient>,
  objectType: Event['objectType'],
  start: number,
  until: number
) => {
  let end = until;
  for (;;) {
    const minWindow = end === start + 1;
    try {
      const result = parseWithServiceError(
        updatesSchema,
        await client.getUpdatedRecordIds(objectType, iso(start), iso(end)),
        'Salesforce returned an invalid Get Updated response.'
      );
      if (minWindow || result.ids.length <= maxIdsPerPoll) return { ...result, end };
    } catch (error) {
      const body = getApiErrorResponseWithBody(error);
      const providerError = flattenSalesforceErrorResponse(body?.data, body?.status);
      if (
        typeof providerError !== 'object' ||
        providerError === null ||
        !('code' in providerError) ||
        providerError.code !== 'EXCEEDED_ID_LIMIT'
      ) {
        throw error;
      }
      if (minWindow) {
        throw salesforceServiceError(
          'Salesforce exceeded its 600,000-ID replication limit for a one-minute window. The checkpoint was preserved.'
        );
      }
    }

    // Salesforce rounds request bounds to a minute; subdivide without advancing the checkpoint.
    end = start + Math.floor((end - start) / 2);
  }
};

const selectIds = (ids: string[], afterId: string | undefined) => {
  const selected: string[] = [];
  let last = afterId;
  for (const candidate of ids.sort()) {
    if (last !== undefined && candidate <= last) continue;
    if (selected.length === maxIdsPerPoll) return { selected, afterId: last };
    selected.push(candidate);
    last = candidate;
  }
  return { selected };
};

export const salesforceRecordChanges = triggerGroup(spec, {
  key: 'record_changes',
  name: 'Salesforce Record Changes',
  description: 'Watch records added or changed on one Salesforce object.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { objectType } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Salesforce object to watch.'
      );
      const client = createSalesforceClient({
        ...ctx.auth,
        apiVersion: ctx.config.apiVersion
      });
      const identity = await identify(client);
      const current = { version: 1 as const, objectType, ...identity };
      const now = Math.floor(Date.now() / minuteMs);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The Salesforce replication checkpoint is invalid. Recreate the callback to start again.'
            );
      if (!saved) return { events: [], updatedState: { ...current, minute: now } };
      if (
        saved.objectType !== objectType ||
        saved.organizationId !== identity.organizationId ||
        saved.userId !== identity.userId
      ) {
        throw salesforceServiceError(
          'The Salesforce replication checkpoint belongs to a different connection or object.'
        );
      }
      if (now - saved.minute >= maxAgeMinutes) {
        throw salesforceServiceError(
          'The Salesforce replication checkpoint is past its 30-day retention limit. Recreate the callback to start again.'
        );
      }
      if (saved.minute > now) {
        throw salesforceServiceError(
          'The Salesforce replication checkpoint is in the future.'
        );
      }
      // Avoid querying a minute still in progress. An ID cursor pins a one-minute window.
      const end = Math.min(now - 1, saved.minute + (saved.afterId ? 1 : maxWindowMinutes));
      if (end <= saved.minute) return { events: [] };
      const result = await readWindow(client, objectType, saved.minute, end);
      const previousCoverage = saved.minute * minuteMs + (saved.coverageOffsetMs ?? 0);
      const coveredThrough = Date.parse(result.latestDateCovered);
      const requestedThrough = result.end * minuteMs;
      if (coveredThrough > requestedThrough) {
        throw salesforceServiceError(
          'Salesforce returned a replication checkpoint beyond the requested window.'
        );
      }
      if (coveredThrough <= previousCoverage) return { events: [] };
      // A long-running transaction can hold back coverage. Do not start or resume an
      // ID cursor in a still-open window: a later result could introduce IDs behind it.
      if (
        (saved.afterId || result.ids.length > maxIdsPerPoll) &&
        coveredThrough !== requestedThrough
      ) {
        return { events: [] };
      }

      const { selected: ids, afterId } = selectIds(result.ids, saved.afterId);
      const events = new Map<string, { payload: Event; idempotencyKey: string }>();
      for (let offset = 0; offset < ids.length; offset += batchSize) {
        const batch = ids.slice(offset, offset + batchSize);
        const records = parseWithServiceError(
          z.array(recordSchema.nullable()).length(batch.length),
          await client.getRecordCollection(objectType, batch, [
            'Id',
            'Name',
            'SystemModstamp'
          ]),
          'Salesforce returned an invalid sObject Collections response.'
        );
        const expected = new Set(batch);
        for (const record of records) {
          // A record can disappear between the two API calls or change again before retrieval.
          if (!record) continue;
          if (!expected.delete(record.Id)) {
            throw salesforceServiceError(
              'Salesforce returned an unexpected record in the collection.'
            );
          }
          const modifiedAt = Date.parse(record.SystemModstamp);
          // Give each revision to exactly one window. The upper boundary is read
          // by the next window, even when it falls within a minute.
          if (modifiedAt < previousCoverage || modifiedAt >= coveredThrough) continue;
          const payload = {
            objectType,
            organizationId: identity.organizationId,
            recordId: record.Id,
            name: record.Name ?? null,
            systemModifiedAt: record.SystemModstamp
          };
          const idempotencyKey = eventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
      }
      if (afterId !== undefined) {
        return { events: [...events.values()], updatedState: { ...saved, afterId } };
      }
      const minute = Math.floor(coveredThrough / minuteMs);
      const coverageOffsetMs = coveredThrough % minuteMs;
      return {
        events: [...events.values()],
        updatedState: { ...current, minute, ...(coverageOffsetMs ? { coverageOffsetMs } : {}) }
      };
    }
  })
  .routingMatchers(async ctx => [
    await identify(createSalesforceClient({ ...ctx.auth, apiVersion: ctx.config.apiVersion }))
  ])
  .build();

export const salesforceRecordChanged = SlateTrigger.create(spec, {
  key: 'record_changed',
  name: 'Salesforce Record Changed',
  description:
    'Reports the latest readable revision of a newly added or modified Salesforce record.'
})
  .triggerGroup(salesforceRecordChanges)
  .authMethods(['oauth'])
  .scopes(anyOf('api'))
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['organizationId', 'objectType', 'recordId'])
  .matches(input => eventSchema.safeParse(input).success)
  .map(async ({ input }) => ({ type: 'record.changed', id: eventId(input), output: input }))
  .build();
