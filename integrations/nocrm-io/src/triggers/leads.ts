import {
  createApiServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const pageLimit = 12;
const day = 86_400_000;
const overlap = 30 * 60_000;
const maxSeen = pageLimit * pageSize;
const time = z
  .number()
  .int()
  .min(0)
  .max(Date.UTC(9999, 0, 1));
const stamp = z.string().datetime({ offset: true });
const eventSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  status: z.string(),
  step_id: z.number().int().positive().nullish(),
  user_id: z.number().int().positive().nullish(),
  created_at: stamp,
  updated_at: stamp
});
const outputSchema = z.object({
  leadId: eventSchema.shape.id,
  title: eventSchema.shape.title,
  status: eventSchema.shape.status,
  stepId: eventSchema.shape.step_id,
  userId: eventSchema.shape.user_id,
  change: z.enum(['created', 'updated']),
  createdAt: stamp,
  updatedAt: stamp
});
const stateSchema = z
  .object({
    subdomain: z.string(),
    startedAt: time,
    through: time,
    seen: z.array(seenEntrySchema).max(maxSeen),
    scan: z
      .object({
        through: time,
        cursor: z
          .object({
            consumed: z.number().int().positive(),
            lastId: eventSchema.shape.id,
            total: z.number().int().positive()
          })
          .refine(value => value.consumed < value.total)
          .optional()
      })
      .optional()
  })
  .refine(
    value =>
      value.startedAt <= value.through &&
      (!value.scan ||
        (value.scan.through > value.through && value.scan.through - value.through <= day))
  );
const leadList = z.array(eventSchema).max(pageSize);
const totalCount = z.number().int().nonnegative();
const asDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const eventId = (lead: z.infer<typeof eventSchema>) =>
  `${lead.id}:${Date.parse(lead.updated_at)}`;

export const noCrmLeadEvents = triggerGroup(spec, {
  key: 'lead_changes',
  name: 'Lead Changes',
  description: 'Watch saved changes to leads visible to your noCRM.io connection.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const client = Client.fromContext(ctx);
      const subdomain = client.subdomain.toLowerCase();
      const now = Date.now();
      if (ctx.input.state === null)
        return {
          events: [],
          updatedState: { subdomain, startedAt: now, through: now, seen: [] }
        };

      const saved = stateSchema.safeParse(ctx.input.state);
      if (!saved.success || saved.data.subdomain !== subdomain)
        throw createApiServiceError(
          'The lead checkpoint does not match this noCRM.io account.'
        );
      const { scan, ...checkpoint } = saved.data;
      const through = scan?.through ?? Math.min(now - 60_000, checkpoint.through + day);
      if (through <= saved.data.through) return { events: [] };
      const from = Math.max(saved.data.startedAt, saved.data.through - overlap);
      // The reference documents date ranges but not time-of-day precision.
      // Pad calendar dates across timezones and apply the exact UTC filter locally.
      const startDate = asDay(Math.max(0, from - day));
      const endDate = asDay(through + day);
      const seen = new Map(saved.data.seen.map(entry => [entry.key, entry]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let cursor = scan?.cursor;
      let finished = false;
      const restart = () => {
        ctx.warn({
          reason: 'nocrm_poll_results_shifted',
          message:
            'The noCRM.io lead list changed while paging. Retrying the same time window.'
        });
        return { events: [], updatedState: { ...checkpoint, scan: { through } } };
      };
      for (let page = 0; page < pageLimit; page++) {
        // Ask for the previous page's last ID again to detect a shifted offset.
        const offset = cursor ? cursor.consumed - 1 : 0;
        const result = await client.listLeads({
          startDate,
          endDate,
          dateRangeType: 'update',
          limit: pageSize,
          offset,
          order: 'id',
          direction: 'asc',
          includeUnassigned: client.tokenType === 'api_key'
        });
        const parsed = leadList.safeParse(result.leads);
        const total = totalCount.safeParse(result.totalCount);
        if (!parsed.success || !total.success)
          throw createApiServiceError('noCRM.io returned an invalid lead change page.');
        if (cursor && (total.data !== cursor.total || parsed.data[0]?.id !== cursor.lastId))
          return restart();
        if (parsed.data.length !== Math.min(pageSize, total.data - offset)) {
          if (cursor) return restart();
          throw createApiServiceError('noCRM.io returned an inconsistent lead count.');
        }
        let lastId = cursor?.lastId ?? 0;
        for (const payload of cursor ? parsed.data.slice(1) : parsed.data) {
          if (payload.id <= lastId)
            throw createApiServiceError(
              'noCRM.io returned leads out of ID order; the checkpoint was not advanced.'
            );
          lastId = payload.id;
          const at = Date.parse(payload.updated_at);
          if (!Number.isFinite(at))
            throw createApiServiceError('noCRM.io returned an invalid lead update time.');
          if (at < from || at >= through) continue;
          const idempotencyKey = eventId(payload);
          const key = seenEntryKey(idempotencyKey);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }
        const consumed = offset + parsed.data.length;
        if (consumed === total.data) {
          finished = true;
          break;
        }
        cursor = { consumed, lastId, total: total.data };
      }
      const completedThrough = finished ? through : checkpoint.through;
      return {
        events,
        updatedState: {
          ...checkpoint,
          through: completedThrough,
          ...(finished ? {} : { scan: { through, cursor } }),
          seen: pruneSeenEntries(seen.values(), {
            cutoff: completedThrough - overlap,
            maxEntries: maxSeen,
            onOverflow: dropped =>
              ctx.warn({
                reason: 'nocrm_poll_seen_limit',
                message: 'noCRM.io change history exceeded the deduplication limit.',
                dropped
              })
          })
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    { subdomain: Client.fromContext(ctx).subdomain.toLowerCase() }
  ])
  .build();

export const noCrmLeadChanged = SlateTrigger.create(spec, {
  key: 'lead_changed',
  name: 'Lead Changed'
})
  .triggerGroup(noCrmLeadEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['leadId', 'status', 'stepId', 'userId', 'change'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'lead.changed',
    id: eventId(input),
    output: {
      leadId: input.id,
      title: input.title,
      status: input.status,
      stepId: input.step_id,
      userId: input.user_id,
      change:
        Date.parse(input.created_at) === Date.parse(input.updated_at) ? 'created' : 'updated',
      createdAt: input.created_at,
      updatedAt: input.updated_at
    }
  }))
  .build();
