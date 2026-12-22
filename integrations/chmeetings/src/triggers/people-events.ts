import { createHash } from 'node:crypto';
import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const day = 86_400_000;
const pageSize = 100;
const pageBudget = 10;
const cap = pageSize * pageBudget;
const personId = z.string().regex(/^[1-9]\d{0,18}$/);
const organizationId = z.string().min(1).max(256);
const date = z.iso.date();
const apiPersonSchema = z.object({
  id: z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), personId]),
  created_on: z.iso.datetime({ local: true, offset: true }),
  full_name: z.string().nullish()
});
const pageSchema = z.object({
  organizationId,
  result: z.object({
    data: z.array(apiPersonSchema).max(pageSize),
    page: z.number().int().positive(),
    total: z.number().int().nonnegative(),
    page_size: z.literal(pageSize)
  })
});
const checkpoint = z.object({
  version: z.literal(1),
  organizationId,
  seen: z.array(z.object({ personId, date })).max(cap)
});
const outputSchema = z.object({
  organizationId,
  personId,
  createdOn: z.iso.datetime({ local: true, offset: true }),
  name: z.string().nullable()
});
const eventSchema = outputSchema.extend({ kind: z.literal('person.observed') });
const eventId = (event: z.infer<typeof outputSchema>) =>
  JSON.stringify([event.organizationId, event.personId, event.createdOn]);
const dateAt = (time: number) => new Date(time).toISOString().slice(0, 10);
const pollError = (reason: string, message: string) =>
  createApiServiceError(message, { reason: `chmeetings_poll_${reason}` });

export const peopleEvents = triggerGroup(spec, {
  key: 'people_events',
  name: 'People Events',
  description:
    'Watch recently created, active profiles as they become visible to the connected organization.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const saved = ctx.input.state === null ? null : checkpoint.safeParse(ctx.input.state);
      if (saved && !saved.success)
        throw pollError(
          'invalid_checkpoint',
          'The saved ChMeetings people checkpoint is invalid.'
        );
      const previous = saved?.data;
      const now = Date.now();
      // These filters are church-local dates. Include adjacent dates on both
      // sides of UTC rather than interpreting offsetless provider timestamps as UTC.
      const createdFrom = dateAt(now - 2 * day);
      const createdTo = dateAt(now + day);
      const seen = new Map<string, string>(
        previous?.seen
          .filter(entry => entry.date >= createdFrom)
          .map(entry => [entry.personId, entry.date])
      );
      const client = new Client(ctx.auth);
      const observed = new Set<string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let total: number | undefined;
      let scopedOrganization = previous?.organizationId;
      for (let page = 1; page <= pageBudget; page++) {
        const response = pageSchema.safeParse(
          await client.listRecentlyCreatedPeople({ createdFrom, createdTo, page, pageSize })
        );
        if (!response.success)
          throw pollError(
            'invalid_response',
            'ChMeetings returned an invalid people page or omitted the organization identity.'
          );
        const { organizationId, result } = response.data;
        scopedOrganization ??= organizationId;
        if (organizationId !== scopedOrganization)
          throw pollError(
            'organization_changed',
            'The ChMeetings API key now acts on a different organization. Recreate the callback for that organization.'
          );
        total ??= result.total;
        if (total > cap)
          throw pollError(
            'page_limit',
            'ChMeetings returned more than 1,000 recently created profiles. The checkpoint was not advanced.'
          );
        if (
          result.page !== page ||
          result.total !== total ||
          result.data.length !== Math.max(0, Math.min(pageSize, total - observed.size))
        )
          throw pollError(
            'inconsistent_page',
            'The ChMeetings people list changed during polling. The checkpoint was not advanced.'
          );
        for (const person of result.data) {
          const id = String(person.id);
          const createdDate = person.created_on.slice(0, 10);
          if (createdDate < createdFrom || createdDate > createdTo || observed.has(id))
            throw pollError(
              'inconsistent_page',
              'ChMeetings returned a repeated profile or one outside the requested dates.'
            );
          observed.add(id);
          if (previous && !seen.has(id)) {
            const payload = {
              kind: 'person.observed' as const,
              organizationId,
              personId: id,
              createdOn: person.created_on,
              name: person.full_name ?? null
            };
            events.push({ payload, idempotencyKey: eventId(payload) });
          }
          seen.set(id, createdDate);
        }
        if (observed.size === total) {
          // Keep disappeared IDs until they age out, so an archive/restore
          // cycle does not dispatch the same creation again.
          if (seen.size > cap)
            throw pollError(
              'state_limit',
              'Too many recent ChMeetings profiles were seen to persist the checkpoint.'
            );
          return {
            events,
            updatedState: {
              version: 1,
              organizationId,
              seen: [...seen].map(([personId, date]) => ({ personId, date }))
            }
          };
        }
      }
      throw pollError(
        'page_limit',
        'The ChMeetings people scan could not finish. The checkpoint was not advanced.'
      );
    }
  })
  .routingMatchers(async ({ auth }) => [
    {
      connection: createHash('sha256')
        .update('chmeetings:people-poll:')
        .update(auth.token)
        .digest('hex')
    }
  ])
  .build();

export const personObserved = SlateTrigger.create(spec, {
  key: 'person_observed',
  name: 'Newly Observed Person',
  description:
    'Receive an active, recently created ChMeetings profile when it first appears after activation.'
})
  .triggerGroup(peopleEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['organizationId', 'personId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => {
    const { kind, ...output } = input;
    return { type: kind, id: eventId(output), output };
  })
  .build();
