import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { KaleidoClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1).max(128);
const consortiumId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const selectionSchema = z.object({
  consortiumId: consortiumId.describe('Consortium ID from List Consortia.')
});
const outputSchema = selectionSchema.extend({
  region: z.string(),
  auditLogId: id,
  action: z.string().min(1),
  resourceType: z.string().min(1),
  resourceId: id.nullish(),
  organizationId: id.nullish(),
  timestamp: z.number().finite()
});
const rowSchema = z.object({
  _id: id,
  consortia_id: consortiumId.nullish(),
  org_id: id.nullish(),
  action: outputSchema.shape.action,
  objectType: outputSchema.shape.resourceType,
  timestamp: outputSchema.shape.timestamp,
  data: z.object({ _id: id.nullish() }).nullish()
});
const overlap = 500;
const batchSize = 250;
const positionSchema = outputSchema.pick({ timestamp: true, auditLogId: true });
type Position = z.infer<typeof positionSchema>;
const compare = (a: Position, b: Position) =>
  a.timestamp - b.timestamp ||
  (a.auditLogId < b.auditLogId ? -1 : a.auditLogId > b.auditLogId ? 1 : 0);
const position = ({ timestamp, auditLogId }: Position): Position => ({
  timestamp,
  auditLogId
});
const stateSchema = selectionSchema.extend({
  version: z.literal(2),
  region: z.string(),
  lowerBound: positionSchema.nullable(),
  seen: z.array(positionSchema).max(overlap)
});
const eventId = (input: z.infer<typeof outputSchema>) =>
  JSON.stringify([input.region, input.consortiumId, input.auditLogId]);

export const auditEvents = triggerGroup(spec, {
  key: 'audit_events',
  name: 'Consortium Audit Events',
  eventSchema: outputSchema,
  selectionSchema
})
  .selectionOptions({
    consortiumId: {
      list: async ({ auth, config, input }) => {
        const rows = parseWithServiceError(
          z.array(z.object({ _id: consortiumId, name: z.string().nullish() })),
          await new KaleidoClient({ ...auth, ...config }).listConsortia(),
          'Kaleido returned an invalid consortium list.'
        );
        const query = input.query?.trim().toLowerCase();
        return {
          options: rows
            .filter(row => !query || `${row.name} ${row._id}`.toLowerCase().includes(query))
            .map(row => ({ value: row._id, label: row.name || row._id })),
          nextPageToken: null
        };
      }
    }
  })
  .routingMatchers(async ({ auth, config }) => [
    {
      region: config.region,
      credentialId: createHash('sha256').update(auth.token).digest('hex')
    }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, config, input }) => {
      const { consortiumId } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select a Kaleido consortium.'
      );
      const { region } = config;
      const previous =
        input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              input.state,
              'Invalid Kaleido audit checkpoint.'
            );
      if (previous && (previous.region !== region || previous.consortiumId !== consortiumId)) {
        throw createApiServiceError(
          'The Kaleido audit checkpoint is for a different consortium.'
        );
      }
      const api = new KaleidoClient({ token: auth.token, region });
      const entries = parseWithServiceError(
        z.array(rowSchema),
        await api.listAuditLogs({ consortiumId }),
        'Kaleido returned an invalid consortium audit entry.'
      );
      const current = new Map<string, z.infer<typeof outputSchema>>();
      for (const row of entries) {
        if (row.consortia_id && row.consortia_id !== consortiumId) {
          throw createApiServiceError(
            'Kaleido returned an audit entry for a different consortium.'
          );
        }
        current.set(row._id, {
          region,
          consortiumId,
          auditLogId: row._id,
          action: row.action,
          resourceType: row.objectType,
          resourceId: row.data?._id,
          organizationId: row.org_id,
          timestamp: row.timestamp
        });
      }
      const sorted = [...current.values()].sort(compare);
      if (!previous) {
        const boundary = sorted.at(-overlap - 1);
        return {
          events: [],
          updatedState: {
            version: 2,
            region,
            consortiumId,
            lowerBound: boundary ? position(boundary) : null,
            seen: sorted.slice(-overlap).map(position)
          }
        };
      }

      const recorded = new Map(previous.seen.map(entry => [entry.auditLogId, entry]));
      const boundary = previous.lowerBound;
      const candidates = sorted.filter(
        entry => (!boundary || compare(entry, boundary) > 0) && !recorded.has(entry.auditLogId)
      );
      const accepted = candidates.slice(0, batchSize);
      for (const entry of accepted) recorded.set(entry.auditLogId, position(entry));
      const settled = [...recorded.values()].sort(compare);
      // At most `overlap` old positions can be beyond the last accepted entry.
      // The new boundary therefore cannot overtake the still-pending candidates.
      const lowerBound = settled.at(-overlap - 1) ?? boundary;
      return {
        events: accepted.map(payload => ({ payload, idempotencyKey: eventId(payload) })),
        updatedState: {
          version: 2,
          region,
          consortiumId,
          lowerBound,
          seen: settled.slice(-overlap)
        }
      };
    }
  })
  .build();

export const auditEntryRecorded = SlateTrigger.create(spec, {
  key: 'audit_entry_recorded',
  name: 'Consortium Audit Entry Recorded',
  description:
    'Occurs when Kaleido records a new administrative action for the selected consortium.'
})
  .triggerGroup(auditEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['consortiumId', 'action', 'resourceType', 'resourceId'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'audit.entry.recorded',
    id: eventId(input),
    output: input
  }))
  .build();
