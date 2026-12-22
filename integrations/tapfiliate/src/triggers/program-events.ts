import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { TapfiliateClient } from '../lib/client';
import { spec } from '../spec';

const hour = 3_600_000;
const object = z.record(z.string(), z.unknown());
const text = z.string().nullish();
const conversion = z.object({
  id: z.union([z.string(), z.number()]),
  external_id: z.union([z.string(), z.number()]).nullish(),
  amount: z.union([z.number(), z.string()]).nullish(),
  created_at: text,
  program: object.nullish(),
  affiliate: object.nullish(),
  customer: object.nullish(),
  commissions: z.array(object).nullish(),
  meta_data: z.unknown().optional()
});
const affiliate = z.object({
  id: z.string().min(1),
  firstname: text,
  lastname: text,
  email: text,
  company: object.nullish(),
  affiliate_group_id: text,
  parent_id: text,
  created_at: z.string().min(1),
  meta_data: z.unknown().optional(),
  custom_fields: z.unknown().optional()
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.string())
});

const source = <T extends z.ZodType<{ id: string | number; created_at?: string | null }>>(
  key: string,
  name: string,
  row: T,
  lookback: number,
  list: (client: TapfiliateClient, from: number, page: number) => Promise<unknown>,
  stopAtOlder: boolean
) =>
  triggerGroup(spec, { key, name, eventSchema: row })
    .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const state =
          ctx.input.state == null
            ? null
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'The saved Tapfiliate checkpoint is invalid.'
              );
        const now = Date.now();
        const from = (state?.through ?? now) - lookback;
        const client = new TapfiliateClient(ctx.auth);
        const previous = new Set(state?.seen);
        const current = new Set<string>();
        const events: { payload: z.output<T>; idempotencyKey: string }[] = [];

        const done = () => ({
          events,
          updatedState: { through: now, seen: [...current] }
        });

        for (let page = 1; page <= 40; page++) {
          const rows = parseWithServiceError(
            z.array(z.unknown()),
            await list(client, from, page),
            'Tapfiliate returned an invalid list.'
          );
          let reachedOlder = false;
          for (const value of rows) {
            const parsed = row.safeParse(value);
            if (!parsed.success) {
              ctx.warn('tapfiliate_row_skipped');
              continue;
            }
            const item = parsed.data;
            if (stopAtOlder && Date.parse(item.created_at ?? '') < from) {
              reachedOlder = true;
              continue;
            }
            const id = String(item.id);
            if (current.has(id)) continue;
            current.add(id);
            if (state && !previous.has(id)) events.push({ idempotencyKey: id, payload: item });
          }
          // Tapfiliate returns 25 items per page.
          if (reachedOlder || rows.length < 25) return done();
        }
        // Lists are newest first, so only the oldest rows of the window are left out.
        ctx.warn('tapfiliate_window_truncated');
        return done();
      }
    })
    .build();

export const conversionEvents = source(
  'conversion_events',
  'Conversion Events',
  conversion,
  24 * hour,
  (client, from, page) =>
    client.listConversions({ dateFrom: new Date(from).toISOString().slice(0, 10), page }),
  false
);

export const affiliateEvents = source(
  'affiliate_events',
  'Affiliate Events',
  affiliate,
  hour,
  (client, _from, page) => client.listAffiliates({ page }),
  true
);

export const conversionCreated = SlateTrigger.create(spec, {
  key: 'conversion_created',
  name: 'Conversion Created',
  description: 'A new conversion was recorded.'
})
  .triggerGroup(conversionEvents)
  .input(conversion)
  .output(conversion)
  .eventAttributes(['id', 'external_id'])
  .matches(payload => conversion.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'conversion.created',
    id: String(input.id),
    output: input
  }))
  .build();

export const affiliateCreated = SlateTrigger.create(spec, {
  key: 'affiliate_created',
  name: 'Affiliate Created',
  description: 'A new affiliate signed up or was added.'
})
  .triggerGroup(affiliateEvents)
  .input(affiliate)
  .output(affiliate)
  .eventAttributes(['id', 'email'])
  .matches(payload => affiliate.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'affiliate.created', id: input.id, output: input }))
  .build();
