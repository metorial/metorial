import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const maxSpanMs = 21_600_000;
const stateSchema = z.object({
  company: z.string().min(1),
  from: z.number().int().nonnegative(),
  spanMs: z.number().int().min(1).max(maxSpanMs).optional()
});
const outputSchema = z.object({
  ticketId: z.number().int().positive(),
  subject: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  archived: z.boolean().optional()
});
const eventSchema = outputSchema.extend({ type: z.literal('ticket.created') });
const matcher = (company: string) => ({ company: company.toLowerCase() });

export const ticketEvents = triggerGroup(spec, {
  key: 'tickets',
  name: 'Ticket Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { company } = matcher(ctx.config.companySubdomain);
      if (ctx.input.state == null)
        return { events: [], updatedState: { company, from: Date.now() } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid SupportBee polling state.'
      );
      if (state.company !== company) {
        throw createApiServiceError(
          'The SupportBee ticket checkpoint does not match this desk.'
        );
      }

      const availableUntil = Date.now() - 120_000;
      let { from } = state;
      let spanMs = state.spanMs ?? maxSpanMs;
      if (availableUntil <= from) return { events: [] };
      const client = new Client({ token: ctx.auth.token, companySubdomain: company });
      const events = new Map<string, z.infer<typeof eventSchema>>();
      // Older pending page numbers are intentionally ignored. Restart at the last
      // fully covered timestamp, and only commit windows covered by a single response.
      for (let reads = 0; reads < 5 && from < availableUntil; reads++) {
        const until = Math.min(availableUntil, from + spanMs);
        const result = await client.listTickets({
          page: 1,
          perPage: 99,
          archived: 'any',
          spam: true,
          trash: true,
          sortBy: 'creation_time',
          // Both provider filters are strict. Include the upper boundary for local checking.
          since: new Date(from).toISOString(),
          until: new Date(until + 1).toISOString()
        });
        if (
          result.currentPage !== 1 ||
          !Number.isSafeInteger(result.totalPages) ||
          result.totalPages < 0 ||
          (result.totalPages === 0 && result.tickets.length > 0) ||
          (result.totalPages > 1 && !result.tickets.length)
        ) {
          throw createApiServiceError('SupportBee returned inconsistent ticket pagination.');
        }
        if (result.totalPages > 1) {
          if (until - from === 1) {
            ctx.warn({
              message:
                'A single millisecond contains more tickets than SupportBee can return on one page.',
              reason: 'supportbee_ticket_window_too_dense'
            });
            spanMs = 1;
            break;
          }
          spanMs = Math.floor((until - from) / 2);
          continue;
        }
        for (const ticket of result.tickets) {
          const output = parseWithServiceError(
            outputSchema,
            ticket,
            'Invalid SupportBee ticket.'
          );
          const time = Date.parse(output.createdAt);
          if (time > from && time <= until) {
            events.set(String(output.ticketId), { ...output, type: 'ticket.created' });
          }
        }
        from = until;
        if (result.tickets.length <= 24) spanMs = Math.min(maxSpanMs, spanMs * 2);
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: { company, from, spanMs }
      };
    }
  })
  .routingMatchers(async ctx => [matcher(ctx.config.companySubdomain)])
  .build();

export const ticketCreated = SlateTrigger.create(spec, {
  key: 'ticket_created',
  name: 'Ticket Created',
  description: 'Runs when a new ticket appears in your SupportBee desk.'
})
  .triggerGroup(ticketEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['ticketId', 'archived'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: String(output.ticketId),
    output
  }))
  .build();
