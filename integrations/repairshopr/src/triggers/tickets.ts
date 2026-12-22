import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const text = z.string().nullish();
const ticket = z.object({
  id: z.number().int().positive(),
  number: z.union([z.number(), z.string()]).nullish(),
  subject: text,
  status: text,
  priority: text,
  problem_type: text,
  customer_id: z.number().nullish(),
  customer_business_then_name: text,
  user_id: z.number().nullish(),
  created_at: text,
  due_date: text
});
const page = z.object({
  tickets: z.array(z.unknown()),
  meta: z.object({ total_pages: z.number().nullish() }).nullish()
});
const eventSchema = z.object({
  ticketId: z.number(),
  number: z.string().nullable(),
  subject: z.string().nullable(),
  status: z.string().nullable(),
  priority: z.string().nullable(),
  problemType: z.string().nullable(),
  customerId: z.number().nullable(),
  customerName: z.string().nullable(),
  assignedUserId: z.number().nullable(),
  createdAt: z.string().nullable(),
  dueDate: z.string().nullable()
});
const scan = z.object({ startedAt: z.number(), page: z.number(), highest: z.number() });
const checkpoint = z.object({
  account: z.string(),
  floor: z.number().nullable(),
  since: z.number(),
  scan: scan.nullable()
});
const dayMs = 86_400_000;
const pagesPerPoll = 10;
const pageSize = 25;

export const newTickets = triggerGroup(spec, {
  key: 'new_tickets',
  name: 'New Tickets',
  description: 'Checks RepairShopr for newly created tickets.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const account = ctx.config.subdomain.toLowerCase();
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid RepairShopr ticket checkpoint.'
            );
      const state =
        saved?.account === account
          ? saved
          : { account, floor: null, since: Date.now(), scan: null };
      const client = new Client({ token: ctx.auth.token, subdomain: ctx.config.subdomain });
      // The extra day covers the account time zone and date-only filtering.
      const createdAfter = new Date(state.since - dayMs).toISOString().slice(0, 10);
      const startedAt = state.scan?.startedAt ?? Date.now();
      let current = state.scan?.page ?? 1;
      let highest = state.scan?.highest ?? state.floor ?? 0;
      let complete = false;
      const events = new Map<
        number,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (let read = 0; read < pagesPerPoll && !complete; read++, current++) {
        const result = parseWithServiceError(
          page,
          await client.listTickets({ createdAfter, page: current }),
          'RepairShopr returned an invalid ticket list.'
        );
        for (const row of result.tickets) {
          const parsed = ticket.safeParse(row);
          if (!parsed.success) {
            ctx.warn('repairshopr_ticket_unreadable');
            continue;
          }
          const t = parsed.data;
          highest = Math.max(highest, t.id);
          if (state.floor === null || t.id <= state.floor) continue;
          if (t.created_at && Date.parse(t.created_at) < state.since - 2 * dayMs) continue;
          events.set(t.id, {
            idempotencyKey: `${account}:${t.id}`,
            payload: {
              ticketId: t.id,
              number: t.number == null ? null : String(t.number),
              subject: t.subject ?? null,
              status: t.status ?? null,
              priority: t.priority ?? null,
              problemType: t.problem_type ?? null,
              customerId: t.customer_id ?? null,
              customerName: t.customer_business_then_name ?? null,
              assignedUserId: t.user_id ?? null,
              createdAt: t.created_at ?? null,
              dueDate: t.due_date ?? null
            }
          });
        }
        const total = result.meta?.total_pages;
        complete =
          result.tickets.length === 0 ||
          (total == null ? result.tickets.length < pageSize : current >= total);
      }
      return {
        events: [...events.values()].sort((a, b) => a.payload.ticketId - b.payload.ticketId),
        updatedState: complete
          ? { account, floor: highest, since: startedAt, scan: null }
          : { ...state, scan: { startedAt, page: current, highest } }
      };
    }
  })
  .routingMatchers(async ctx => [{ account: ctx.config.subdomain.toLowerCase() }])
  .build();

export const ticketCreated = SlateTrigger.create(spec, {
  key: 'ticket_created',
  name: 'Ticket Created',
  description: 'A new ticket was created in RepairShopr.'
})
  .triggerGroup(newTickets)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['ticketId', 'status', 'customerId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'ticket.created',
    id: String(input.ticketId),
    output: input
  }))
  .build();
