import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { SegmentClient } from '../lib/client';
import { segmentServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 100;
const publicationDelayMs = 5 * 60 * 1000;
const retentionMs = 90 * 24 * 60 * 60 * 1000;
const maxWindowMs = 24 * 60 * 60 * 1000;
const id = z.string().min(1);
const timestamp = z.iso.datetime({ offset: true });
const auditEvent = z.object({
  id,
  timestamp,
  type: id,
  actor: z.string(),
  actorEmail: z.string().nullish(),
  resourceId: z.string(),
  resourceType: z.string(),
  resourceName: z.string()
});
const eventSchema = auditEvent.extend({ workspaceId: id });
const outputSchema = eventSchema.omit({ id: true, type: true }).extend({
  auditEventId: id,
  eventType: id
});
const epoch = z.number().int().min(1000).max(8_640_000_000_000_000);
const cursor = z.string().min(1).max(8192);
const stateSchema = z
  .object({
    workspaceId: id,
    region: z.enum(['us', 'eu']),
    from: epoch,
    pending: z.object({ to: epoch, cursor }).optional()
  })
  .refine(state => !state.pending || state.pending.to > state.from);
const pageSchema = z.object({
  events: z.array(auditEvent).max(pageSize),
  pagination: z.object({ next: cursor.nullish() }).nullish()
});

const eventKey = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.workspaceId, event.id]);
const iso = (value: number) => new Date(value).toISOString();

const getWorkspace = async (client: SegmentClient) => {
  const workspace = z.object({ id }).safeParse(await client.getWorkspace());
  if (!workspace.success) throw segmentServiceError('Invalid Segment workspace response.');
  return workspace.data.id;
};

export const auditTrail = triggerGroup(spec, {
  key: 'audit_trail',
  name: 'Workspace Audit Trail',
  description: 'Watch recorded administrative activity in a Segment Business workspace.',
  eventSchema
})
  .routingMatchers(async ({ auth, config }) => {
    if (!auth.token) return [];
    return [
      {
        workspaceId: await getWorkspace(new SegmentClient(auth.token, config.region)),
        region: config.region
      }
    ];
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, config, input } = ctx;
      if (!auth.token)
        throw segmentServiceError('Use a Segment Public API token with Audit Trail access.');
      const { region } = config;
      const client = new SegmentClient(auth.token, region);
      const workspaceId = await getWorkspace(client);
      const now = Date.now();
      const saved = stateSchema.safeParse(input.state);
      if (input.state != null && !saved.success)
        throw segmentServiceError('Invalid Audit Trail checkpoint.');
      if (
        !saved.success ||
        saved.data.workspaceId !== workspaceId ||
        saved.data.region !== region
      ) {
        return { events: [], updatedState: { workspaceId, region, from: now } };
      }

      let { from, pending } = saved.data;
      // Older records are gone, so failing here would stop the poll for good.
      if (from < now - retentionMs) {
        ctx.warn('segment_audit_checkpoint_expired');
        from = now - retentionMs + maxWindowMs;
        pending = undefined;
      }
      const to = pending?.to ?? Math.min(now - publicationDelayMs, from + maxWindowMs);
      if (to <= from) return { events: [] };

      // Segment's bounds are exclusive. Widen the lower query bound and enforce
      // [from, to) locally so events exactly at a window boundary are not lost.
      const page = pageSchema.safeParse(
        await client.listAuditEvents({
          startTime: iso(from - 1000),
          endTime: iso(to),
          count: pageSize,
          cursor: pending?.cursor
        })
      );
      if (!page.success) throw segmentServiceError('Invalid Segment Audit Trail page.');
      const next = page.data.pagination?.next;
      if (next && next === pending?.cursor) {
        throw segmentServiceError('Segment returned a repeated Audit Trail cursor.');
      }
      const events = new Map<string, z.infer<typeof eventSchema>>();
      for (const audit of page.data.events) {
        const time = Date.parse(audit.timestamp);
        if (time < from || time >= to) continue;
        const payload = { ...audit, workspaceId };
        events.set(eventKey(payload), payload);
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: next
          ? { workspaceId, region, from, pending: { to, cursor: next } }
          : { workspaceId, region, from: to }
      };
    }
  })
  .build();

export const auditEventRecorded = SlateTrigger.create(spec, {
  key: 'audit_event_recorded',
  name: 'Workspace Audit Event Recorded',
  description:
    'Run when Segment records a workspace action, such as a source change or user invitation.'
})
  .triggerGroup(auditTrail)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['workspaceId', 'eventType', 'resourceId', 'resourceType'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { id: auditEventId, type, ...output } }) => ({
    type: 'audit.event_recorded',
    id: eventKey({ ...output, id: auditEventId, type }),
    output: { ...output, auditEventId, eventType: type }
  }))
  .build();
