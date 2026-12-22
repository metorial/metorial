import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const overlap = 30 * minute;
const step = 24 * 60 * minute;
const maxPages = 20;
const outputSchema = z.object({
  email: z.string(),
  unsubscribedAt: z.string(),
  unsubscriptionType: z.string().nullable()
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()])),
  pending: z.object({ through: z.number(), page: z.number() }).optional()
});
const timestamp = (time: number) => new Date(time).toISOString().replace('Z', '+00:00');

export const unsubscribeEvents = triggerGroup(spec, {
  key: 'unsubscribe_events',
  name: 'Unsubscribe Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [
    { connection: seenEntryKey(`${ctx.config.accountEmail}:${ctx.auth.token}`) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { through: now, seen: [] } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Doppler unsubscribe checkpoint is invalid.'
      );
      const through = state.pending?.through ?? Math.min(now, state.through + step);
      const firstPage = state.pending?.page ?? 1;
      const from = state.through - overlap;
      const client = new Client({
        token: ctx.auth.token,
        accountEmail: ctx.config.accountEmail
      });
      const seen = new Map(state.seen);
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let nextPage: number | undefined;
      for (let page = firstPage; ; page++) {
        const response = await client.getUnsubscribed({
          from: timestamp(from),
          to: timestamp(through),
          page,
          pageSize: 100
        });
        for (const contact of response.items) {
          const at = Date.parse(contact.unsubscriptionDate ?? '');
          const key = `${contact.email}:${contact.unsubscriptionDate}`;
          if (!contact.unsubscriptionDate || !(at >= from) || seen.has(key)) continue;
          seen.set(key, at);
          events.push({
            idempotencyKey: key,
            payload: {
              email: contact.email,
              unsubscribedAt: contact.unsubscriptionDate,
              unsubscriptionType: contact.unsubscriptionType ?? null
            }
          });
        }
        if (page >= response.pagesCount) break;
        // The next poll resumes here, repeating this page in case rows moved.
        if (page - firstPage + 1 === maxPages) {
          nextPage = page;
          break;
        }
      }
      if (nextPage)
        return {
          events,
          updatedState: {
            through: state.through,
            seen: [...seen],
            pending: { through, page: nextPage }
          }
        };
      return {
        events,
        updatedState: {
          through,
          seen: [...seen].filter(([, at]) => at >= through - overlap)
        }
      };
    }
  })
  .build();

export const contactUnsubscribed = SlateTrigger.create(spec, {
  key: 'contact_unsubscribed',
  name: 'Contact Unsubscribed',
  description: 'Occurs when a contact is unsubscribed or removed from the account.'
})
  .triggerGroup(unsubscribeEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['unsubscriptionType'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'contact.unsubscribed',
    id: `${input.email}:${input.unsubscribedAt}`,
    output: input
  }))
  .build();
