import {
  createApiServiceError,
  parseWithServiceError,
  rememberPageToken,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const groupKey = 'ticket_events';
const eventType = 'ticket.created';
const minute = 60_000;
const pageSize = 100;
const pageBudget = 10;
const statuses = ['open', 'pending', 'on hold', 'solved', 'closed'] as const;
const licenseId = z.number().int().positive();
const outputSchema = z.object({
  licenseId,
  ticketId: z.string().min(1),
  teamId: z.string().min(1),
  assigneeId: z.string().min(1).optional(),
  subject: z.string(),
  status: z.enum(statuses),
  createdAt: z.iso.datetime({ offset: true })
});
const eventSchema = outputSchema.extend({ type: z.literal(eventType) });
const checkpoint = z.object({
  version: z.literal(1),
  licenseId,
  through: z.number().int().nonnegative(),
  pending: z
    .object({
      end: z.number().int().positive(),
      status: z.enum(statuses),
      after: z.string().min(1).max(1024).optional()
    })
    .optional()
});
const idFor = (event: z.infer<typeof outputSchema>) =>
  `${event.licenseId}:ticket:${event.ticketId}:created`;

const getLicenseId = async (client: Client) => {
  const [license] = parseWithServiceError(
    z.tuple([z.object({ ID: licenseId })]),
    await client.listLicenses(),
    'HelpDesk ticket events require access to exactly one license.'
  );
  return license.ID;
};

export const ticketEvents = triggerGroup(spec, {
  key: groupKey,
  name: 'Ticket Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const currentLicense = await getLicenseId(client);
      if (ctx.input.state === null)
        return {
          events: [],
          updatedState: { version: 1, licenseId: currentLicense, through: Date.now() }
        };
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The HelpDesk ticket checkpoint is invalid.'
      );
      if (saved.licenseId !== currentLicense)
        throw createApiServiceError(
          'The HelpDesk license no longer matches the ticket checkpoint.'
        );

      const { pending, ...completed } = saved;
      const end = pending?.end ?? Math.min(Date.now() - minute, saved.through + 60 * minute);
      if (pending && (end <= saved.through || end > saved.through + 60 * minute))
        throw createApiServiceError('The HelpDesk ticket continuation window is invalid.');
      if (end <= saved.through) return { events: [] };
      const createdFrom = new Date(saved.through - 1).toISOString();
      const createdTo = new Date(end).toISOString();
      const events = new Map<string, z.infer<typeof eventSchema>>();
      // The list endpoint documents a default open status. Query each status
      // explicitly, and collapse duplicates if a ticket changes status mid-scan.
      let statusIndex = pending ? statuses.indexOf(pending.status) : 0;
      let pageAfter = pending?.after;
      const seen = new Set(pageAfter ? [pageAfter] : []);
      for (let page = 0; page < pageBudget; page++) {
        const status = statuses[statusIndex];
        if (!status) break;
        const result = await client.listTickets({
          status,
          silo: 'tickets',
          createdFrom,
          createdTo,
          limit: pageSize,
          sortBy: 'createdAt',
          sortOrder: 'asc',
          pageAfter
        });
        for (const ticket of result.data) {
          const event = parseWithServiceError(
            eventSchema,
            {
              type: eventType,
              licenseId: currentLicense,
              ticketId: ticket.id,
              teamId: ticket.teamID,
              assigneeId: ticket.assigneeID,
              // A ticket can be created without a subject.
              subject: ticket.subject ?? '',
              status: ticket.status,
              createdAt: ticket.createdAt
            },
            'HelpDesk returned an invalid ticket for polling.'
          );
          const created = Date.parse(event.createdAt);
          if (created >= saved.through && created < end) events.set(idFor(event), event);
        }
        if (result.pagination?.hasMore) {
          const next = result.pagination.after;
          if (!next) throw createApiServiceError('HelpDesk omitted the next ticket cursor.');
          if (!rememberPageToken(seen, next))
            throw createApiServiceError('HelpDesk repeated a ticket pagination cursor.');
          pageAfter = next;
        } else {
          statusIndex++;
          pageAfter = undefined;
          seen.clear();
        }
      }
      const nextStatus = statuses[statusIndex];
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        // Events and the continuation commit together; `through` marks only
        // windows fully scanned across all statuses.
        updatedState: nextStatus
          ? {
              ...completed,
              pending: { end, status: nextStatus, ...(pageAfter ? { after: pageAfter } : {}) }
            }
          : { ...completed, through: end }
      };
    }
  })
  .routingMatchers(async ctx => [{ licenseId: await getLicenseId(new Client(ctx.auth)) }])
  .build();

export const ticketCreated = SlateTrigger.create(spec, {
  key: 'ticket_created',
  name: 'Ticket Created',
  description: 'When a new ticket appears in the HelpDesk tickets folder.'
})
  .triggerGroup(ticketEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['licenseId', 'ticketId', 'teamId', 'assigneeId', 'status'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: idFor(output), output }))
  .build();
