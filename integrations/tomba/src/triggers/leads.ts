import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { TombaClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 60 * 60 * 1000;
const pageSize = 200;
const pageBudget = 10;
const timestamp = z.iso.datetime({ offset: true });
const leadSchema = z
  .object({
    id: z.number().int().positive(),
    created_at: timestamp,
    email: z.string().nullish(),
    first_name: z.string().nullish(),
    last_name: z.string().nullish(),
    company: z.string().nullish(),
    list_id: z.number().int().nullish()
  })
  .passthrough();
const eventSchema = z.object({ lead: leadSchema });
const outputSchema = eventSchema.extend({
  leadId: z.string(),
  listId: z.string().nullable(),
  createdAt: timestamp
});
const pageSchema = z.object({
  data: z.object({
    leads: z.array(leadSchema).max(pageSize),
    meta: z.object({ total: z.number().int().nonnegative() }).optional()
  })
});
const checkpoint = z.object({
  startedAt: z.number().int(),
  through: z.number().int(),
  seen: z.array(seenEntrySchema)
});
const identity = (auth: { apiKey: string; apiSecret: string }) => ({
  credential: createHash('sha256')
    .update(JSON.stringify([auth.apiKey, auth.apiSecret]))
    .digest('hex')
});
const leadCreatedId = (id: number) => `lead.created:${id}`;

export const leadEvents = triggerGroup(spec, {
  key: 'leads',
  name: 'Lead Events',
  description: 'Watch for newly saved leads without changing your Tomba webhook settings.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [identity(auth)])
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, input }) {
      const now = Date.now();
      const saved =
        input.state == null
          ? null
          : parseWithServiceError(checkpoint, input.state, 'Invalid Tomba lead checkpoint.');
      if (saved && now <= saved.through) return { events: [] };
      const startedAt = saved?.startedAt ?? now;
      const from = Math.max(startedAt, (saved?.through ?? now) - overlap);
      const seen = new Map(saved?.seen.map(entry => [entry.key, entry]));
      const api = new TombaClient(auth);
      const batchIds = new Set<number>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let total: number | undefined;
      let previousTime = Number.POSITIVE_INFINITY;

      for (let page = 1; page <= pageBudget; page++) {
        const result = parseWithServiceError(
          pageSchema,
          await api.listLeadsForTrigger(page, pageSize),
          'Tomba returned an invalid lead page.'
        );
        const rows = result.data.leads;
        const pageTotal = result.data.meta?.total ?? 0;
        const offset = (page - 1) * pageSize;
        if (
          (total !== undefined && pageTotal !== total) ||
          rows.length !== Math.max(0, Math.min(pageSize, pageTotal - offset))
        ) {
          throw createApiServiceError(
            'The Tomba lead list changed while reading it. Please retry.'
          );
        }
        total = pageTotal;
        for (const lead of rows) {
          const at = Date.parse(lead.created_at);
          if (at > previousTime || batchIds.has(lead.id)) {
            throw createApiServiceError(
              'The Tomba lead list changed while reading it. Please retry.'
            );
          }
          previousTime = at;
          batchIds.add(lead.id);
          if (!saved || at <= startedAt || at < from || at > now) continue;
          const key = leadCreatedId(lead.id);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload: { lead }, idempotencyKey: key });
        }
        // Tomba rounds total_pages down; total includes the last partial page.
        if (!saved || previousTime < from || offset + rows.length >= total) {
          return {
            events: events.reverse(),
            updatedState: {
              startedAt,
              through: now,
              seen: [...seen.values()].filter(entry => entry.at >= now - overlap)
            }
          };
        }
      }
      throw createApiServiceError('The Tomba lead watch exceeded its polling page limit.');
    }
  })
  .build();

export const leadCreated = SlateTrigger.create(spec, {
  key: 'lead_created',
  name: 'Lead Created',
  description: 'Fires when a lead is newly saved in Tomba.'
})
  .triggerGroup(leadEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['leadId', 'listId'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { lead } }) => ({
    type: 'lead.created',
    id: leadCreatedId(lead.id),
    output: {
      lead,
      leadId: String(lead.id),
      listId: lead.list_id == null ? null : String(lead.list_id),
      createdAt: lead.created_at
    }
  }))
  .build();
