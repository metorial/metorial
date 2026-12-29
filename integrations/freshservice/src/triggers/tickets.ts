import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { freshserviceServiceError } from '../lib/errors';
import { spec } from '../spec';

const ticket = z.object({
  id: z.number().int().positive(),
  subject: z.string().nullish(),
  status: z.number().int(),
  priority: z.number().int(),
  workspace_id: z.number().int().positive().nullish(),
  created_at: z.string().datetime({ offset: true })
});
const event = ticket.extend({ eventId: z.string().min(1) });
const window = z
  .object({
    through: z.number().int(),
    page: z.number().int().min(1).max(500),
    boundary: ticket.pick({ id: true, created_at: true }).nullable().optional()
  })
  .refine(({ page, boundary }) => (page === 1) === (boundary === undefined));
const checkpoint = z.object({
  account: z.string(),
  after: z.number().int(),
  window: window.optional()
});
const pageSize = 100;
const pageBudget = 10;
// New rows push older ones to later pages, which is safe. A tail that moved
// up means a removal may have hidden an unread row.
type Position = Pick<z.infer<typeof ticket>, 'id' | 'created_at'>;
const movedUp = (before: Position[], now: Position[]) => {
  const tail = before.at(-1);
  if (!tail) return false;
  const last = now.at(-1);
  if (!last) return true;
  const difference = Date.parse(last.created_at) - Date.parse(tail.created_at);
  if (difference !== 0) return difference < 0;
  if (last.id === tail.id) return false;
  return now.some(row => row.id === tail.id) || !before.some(row => row.id === last.id);
};

// https://api.freshservice.com/v2/#view_all_ticket
export const ticketEvents = triggerGroup(spec, {
  key: 'ticket_events',
  name: 'Ticket Events',
  description: 'Watch for newly created Freshservice tickets in the primary workspace.',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const account = ctx.config.subdomain.toLowerCase();
      const client = new Client({
        subdomain: account,
        token: ctx.auth.token,
        authType: ctx.auth.authType
      });
      const read = async (after: number, page: number) => {
        const { tickets, hasNext } = await client.listTickets(
          { page, perPage: pageSize, requireTickets: true },
          undefined,
          undefined,
          'desc',
          undefined,
          new Date(after - 1000).toISOString()
        );
        const result = ticket.array().max(pageSize).safeParse(tickets);
        if (!result.success)
          throw freshserviceServiceError('Invalid Freshservice ticket list.');
        return { rows: result.data, hasNext };
      };
      if (ctx.input.state == null) {
        const after = Date.now();
        await read(after, 1);
        return { events: [], updatedState: { account, after } };
      }
      const parsed = checkpoint.safeParse(ctx.input.state);
      if (!parsed.success || parsed.data.account !== account) {
        throw freshserviceServiceError(
          'Invalid Freshservice ticket checkpoint for this account.'
        );
      }
      const { after } = parsed.data;
      const active = parsed.data.window ?? {
        through: Date.now() - 120_000,
        page: 1,
        boundary: undefined
      };
      if (active.through <= after) return { events: [] };
      let start = active.page;
      const boundaryMatches = async () =>
        !movedUp(
          active.boundary ? [active.boundary] : [],
          (await read(after, active.page - 1)).rows
        );
      if (start > 1 && !(await boundaryMatches())) {
        ctx.warn('freshservice_ticket_page_boundary_moved');
        start = 1;
      }
      const replay = () => {
        ctx.warn('freshservice_ticket_page_boundary_moved');
        return {
          events: [],
          updatedState: { account, after, window: { through: active.through, page: 1 } }
        };
      };
      const events = new Map<
        string,
        { payload: z.infer<typeof event>; idempotencyKey: string }
      >();
      const scanned: { page: number; rows: z.infer<typeof ticket>[] }[] = [];
      let complete = false;
      let boundary = active.boundary;
      for (let page = start; page < start + pageBudget; page++) {
        const result = await read(after, page);
        const { rows, hasNext } = result;
        scanned.push({ page, rows });
        for (const row of rows) {
          const created = Date.parse(row.created_at);
          if (created <= after || created > active.through) continue;
          const eventId = `freshservice:${account}:ticket.created:${row.id}`;
          events.set(eventId, { payload: { ...row, eventId }, idempotencyKey: eventId });
        }
        const tail = rows.at(-1);
        // Rows are newest first by creation time, so the rest predate this window.
        if (!hasNext || (tail && Date.parse(tail.created_at) <= after)) {
          complete = true;
          break;
        }
        if (page === 500)
          throw freshserviceServiceError(
            'Freshservice ticket polling reached its page safety limit.'
          );
        boundary = tail ? { id: tail.id, created_at: tail.created_at } : null;
      }
      // Re-read in reverse before publishing: a deletion before an offset can
      // move an unread row to a page we already scanned.
      for (const { page, rows } of scanned.reverse()) {
        if (movedUp(rows, (await read(after, page)).rows)) return replay();
      }
      if (start > 1 && !(await boundaryMatches())) return replay();
      return {
        events: [...events.values()],
        updatedState: complete
          ? { account, after: active.through }
          : {
              account,
              after,
              window: { through: active.through, page: start + pageBudget, boundary }
            }
      };
    }
  })
  .routingMatchers(async ctx => [{ subdomain: ctx.config.subdomain.toLowerCase() }])
  .build();

export const ticketCreated = SlateTrigger.create(spec, {
  key: 'ticket_created',
  name: 'Ticket Created',
  description: 'Runs when a new ticket becomes visible in the Freshservice primary workspace.'
})
  .triggerGroup(ticketEvents)
  .input(event)
  .output(
    z.object({
      ticketId: z.number().int().positive(),
      workspaceId: z.number().int().positive().nullable(),
      subject: z.string().nullable(),
      status: z.number().int(),
      priority: z.number().int(),
      createdAt: z.string().datetime({ offset: true })
    })
  )
  .eventAttributes(['ticketId', 'workspaceId', 'status', 'priority'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'ticket.created',
    id: input.eventId,
    output: {
      ticketId: input.id,
      workspaceId: input.workspace_id ?? null,
      subject: input.subject ?? null,
      status: input.status,
      priority: input.priority,
      createdAt: input.created_at
    }
  }))
  .build();
