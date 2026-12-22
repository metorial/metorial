import { buildApiServiceError, createApiServiceError, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 250;
const requestBudget = 12;
const settleMs = 120_000;
const hourMs = 3_600_000;
export const changes = ['created', 'updated'] as const;
const timeSchema = z.iso.datetime({ offset: true });
const personSchema = z.object({
  id: z.number().int().positive(),
  first_name: z.string().nullish(),
  name: z.string().nullish(),
  created_at: timeSchema,
  updated_at: timeSchema
});
const pageSchema = z.array(z.union([z.object({ person: personSchema }), personSchema]));
const boundsSchema = z
  .object({ after: z.int().nonnegative(), through: z.int().positive().nullable() })
  .refine(({ after, through }) => through === null || through > after);
const fullRange: z.infer<typeof boundsSchema> = { after: 0, through: null };
const stateSchema = z.object({
  accountName: z.string(),
  from: z.number().int().min(0).max(8.64e15),
  pending: z
    .object({
      until: z.number().int().min(0).max(8.64e15),
      change: z.enum(changes),
      ranges: z.array(boundsSchema).min(1)
    })
    .optional()
});
export const eventSchema = z.object({ change: z.enum(changes), person: personSchema });
const accountNameSchema = z
  .string()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const matcher = (accountName: string) => ({ accountName });
export const changedAt = ({ change, person }: z.infer<typeof eventSchema>) =>
  change === 'created' ? person.created_at : person.updated_at;
export const eventId = (event: z.infer<typeof eventSchema>) =>
  `person:${event.person.id}:${event.change}:${Date.parse(changedAt(event))}`;

export const peopleEvents = triggerGroup(spec, {
  key: 'people',
  name: 'People',
  description: 'Check CentralStationCRM for new people and changes to existing people.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const account = accountNameSchema.safeParse(ctx.config.accountName.trim());
      if (!account.success)
        throw createApiServiceError('Enter your CentralStationCRM account subdomain.');
      const accountName = account.data;
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { accountName, from: now } };
      const state = stateSchema.safeParse(ctx.input.state);
      if (!state.success || state.data.accountName !== accountName) {
        throw createApiServiceError(
          'The saved CentralStationCRM poll does not match this account.'
        );
      }
      const { from, pending } = state.data;
      const until = pending?.until ?? Math.min(now - settleMs, from + hourMs);
      if (pending && (until <= from || until > from + hourMs)) {
        throw createApiServiceError('Invalid CentralStationCRM polling window.');
      }
      if (until <= from) return { events: [] };
      const window = `${new Date(from - 1).toISOString()},${new Date(until).toISOString()}`;
      const client = new Client({ token: ctx.auth.token, accountName });
      const events = new Map<string, z.infer<typeof eventSchema>>();
      let change = pending?.change ?? 'created';
      const ranges = pending?.ranges.slice() ?? [fullRange];

      for (let request = 0; request < requestBudget; request++) {
        const range = ranges.pop();
        if (!range) break;
        const { after, through } = range;
        let raw: unknown;
        try {
          // Both endpoint boundary rows are filtered below, regardless of how
          // the provider treats equality in its documented `between` operator.
          raw = await client.listPeople({
            page: 1,
            perpage: pageSize,
            ...(change === 'created'
              ? { order: 'new-asc', 'filter[created_at][between]': window }
              : { order: 'update-asc', 'filter[updated_at][between]': window }),
            ...(through === null
              ? after > 0
                ? { 'filter[id][larger_than]': after }
                : {}
              : { 'filter[id][between]': `${after},${through + 1}` })
          });
        } catch (error) {
          throw buildApiServiceError(error, {
            providerLabel: 'CentralStationCRM',
            reason: 'centralstationcrm_people_poll_failed'
          });
        }
        const batch = pageSchema.safeParse(raw);
        if (!batch.success || batch.data.length > pageSize) {
          throw createApiServiceError('CentralStationCRM returned an invalid people page.');
        }
        const people = batch.data.map(row => ('person' in row ? row.person : row));
        if (
          new Set(people.map(person => person.id)).size !== people.length ||
          people.some(
            person => person.id < after || (through !== null && person.id > through + 1)
          )
        ) {
          throw createApiServiceError('CentralStationCRM did not honor the people ID filter.');
        }
        const inRange = people.filter(
          person => person.id > after && (through === null || person.id <= through)
        );
        if (people.length === pageSize) {
          // A full first page might omit arbitrary IDs because ordering is by
          // date. Partition that ID range and reread each half from page one.
          const ids = inRange.map(person => person.id).sort((a, b) => a - b);
          const pivot = ids[Math.floor(ids.length / 2)];
          if (
            pivot === undefined ||
            pivot <= after + 1 ||
            (through !== null && pivot > through)
          ) {
            throw createApiServiceError(
              'Could not partition the CentralStationCRM people page.'
            );
          }
          ranges.push({ after: pivot - 1, through }, { after, through: pivot - 1 });
          continue;
        }
        for (const person of inRange) {
          const event = { change, person };
          const timestamp = Date.parse(changedAt(event));
          if (timestamp < from || timestamp >= until) continue;
          if (change === 'updated' && timestamp <= Date.parse(person.created_at)) continue;
          events.set(eventId(event), event);
        }
        if (!ranges.length && change === 'created') {
          change = 'updated';
          ranges.push(fullRange);
        }
      }
      return {
        events: Array.from(events, ([idempotencyKey, payload]) => ({
          idempotencyKey,
          payload
        })),
        updatedState: ranges.length
          ? { accountName, from, pending: { until, change, ranges } }
          : { accountName, from: until }
      };
    }
  })
  .routingMatchers(async ctx => {
    const account = accountNameSchema.safeParse(ctx.config.accountName.trim());
    return account.success ? [matcher(account.data)] : [];
  })
  .build();
