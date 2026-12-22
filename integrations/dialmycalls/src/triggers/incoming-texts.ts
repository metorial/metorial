import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlap = 60 * 60_000;
const maxPages = 50;
const row = z.object({
  id: z.string().min(1),
  from_number: z.string().nullish(),
  to_number: z.string().nullish(),
  message: z.string().nullish(),
  created_at: z.string()
});
const eventSchema = z.object({
  incomingTextId: z.string(),
  fromNumber: z.string().nullable(),
  toNumber: z.string().nullable(),
  message: z.string().nullable(),
  createdAt: z.string()
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

// https://www.dialmycalls.com/api-docs documents no sort order, so reading only stops early
// when every row so far has been newest first.
const listAll = async (client: Client, through: number | undefined) => {
  const items: unknown[] = [];
  let newestFirst = true;
  let newest = 0;
  let previous = Number.POSITIVE_INFINITY;
  for (let index = 0; index < maxPages; index++) {
    let page: unknown;
    try {
      page = await client.listIncomingTexts(`records=${index * 100 + 1}-${index * 100 + 100}`);
    } catch (error) {
      if (index > 0 && getUpstreamErrorStatus(error) === 404) return items;
      throw error;
    }
    if (!Array.isArray(page))
      throw createApiServiceError('DialMyCalls returned an invalid incoming text list.');
    items.push(...page);
    if (page.length < 100) return items;
    for (const item of page) {
      const at = Date.parse(row.safeParse(item).data?.created_at ?? '');
      if (Number.isNaN(at)) continue;
      if (at > previous) newestFirst = false;
      previous = at;
      newest = Math.max(newest, at);
    }
    if (newestFirst && previous < (through ?? newest) - overlap) return items;
  }
  throw createApiServiceError(
    'There are too many stored incoming texts to check. Delete older incoming texts in DialMyCalls.'
  );
};

export const incomingTextActivity = triggerGroup(spec, {
  key: 'incoming_texts',
  name: 'Incoming Texts',
  description: 'Text messages received on your DialMyCalls numbers and keywords.',
  eventSchema
})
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
              'The saved DialMyCalls incoming text checkpoint is invalid.'
            );
      const items = await listAll(new Client(ctx.auth), state?.through);
      const window = new Map(state?.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let through = state?.through ?? 0;
      for (const item of items) {
        const text = row.safeParse(item);
        const at = Date.parse(text.data?.created_at ?? '');
        if (!text.success || Number.isNaN(at)) {
          ctx.warn('dialmycalls_incoming_text_skipped');
          continue;
        }
        const key = seenEntryKey(text.data.id);
        through = Math.max(through, at);
        if (state && at < state.through - overlap) continue;
        const known = window.has(key);
        window.set(key, at);
        if (!state || known) continue;
        events.push({
          idempotencyKey: text.data.id,
          payload: {
            incomingTextId: text.data.id,
            fromNumber: text.data.from_number ?? null,
            toNumber: text.data.to_number ?? null,
            message: text.data.message ?? null,
            createdAt: text.data.created_at
          }
        });
      }
      return {
        events,
        updatedState: {
          through,
          seen: [...window].filter(([, at]) => at >= through - overlap)
        }
      };
    }
  })
  .build();

export const textReceived = SlateTrigger.create(spec, {
  key: 'text_received',
  name: 'Text Received',
  description: 'A new incoming text message arrived.'
})
  .triggerGroup(incomingTextActivity)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['incomingTextId', 'toNumber'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: input.incomingTextId,
    type: 'text.received',
    output: input
  }))
  .build();
