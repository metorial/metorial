import { createHash } from 'node:crypto';
import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 30;
const pageLimit = 10;
const lookbackMs = 60 * 60 * 1000;
const eventTypes = ['property.created', 'property.updated'] as const;
const date = z.iso.datetime({ offset: true });
const selectionSchema = z.object({
  zipcode: z
    .string()
    .regex(/^\d{5}$/)
    .describe('French postal code to watch.'),
  transactionType: z.enum(['sale', 'rent']).describe('Watch sales or rentals.')
});
const property = z.object({
  uuid: z.uuid(),
  title: z.string().nullish(),
  price: z.number().nullish(),
  createdAt: date,
  updatedAt: date
});
const page = z.object({
  'hydra:member': z.array(property).max(pageSize),
  'hydra:totalItems': z.number().int().nonnegative(),
  'hydra:view': z.object({ 'hydra:next': z.string().nullish() }).optional()
});
const output = selectionSchema.extend({
  propertyId: property.shape.uuid,
  title: z.string().nullable(),
  price: z.number().nullable(),
  createdAt: date,
  updatedAt: date,
  eventTime: date
});
const eventSchema = output.extend({
  kind: z.enum(eventTypes),
  eventId: z.string().min(1)
});
const failure = (reason: string, message: string) =>
  createApiServiceError(message, { reason: `melo_poll_${reason}` });

export const propertyEvents = triggerGroup(spec, {
  key: 'property_events',
  name: 'Property Events',
  description: 'Watch recently indexed or updated properties in one French postal code.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const selected = selectionSchema.safeParse(ctx.input.selection);
      if (!selected.success)
        throw failure(
          'invalid_selection',
          'Choose a French postal code and sale or rent to watch.'
        );
      const selection = selected.data;
      const now = Math.floor(Date.now() / 1000) * 1000;
      const since = now - lookbackMs;
      const from = new Date(since).toISOString();
      const to = new Date(now).toISOString();
      const client = new Client({
        token: ctx.auth.token,
        environment: ctx.config.environment
      });
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (const kind of eventTypes) {
        const isCreate = kind === 'property.created';
        const seen = new Set<string>();
        let total: number | undefined;
        for (let number = 1; number <= pageLimit; number++) {
          const result = page.safeParse(
            await client.searchProperties({
              'includedZipcodes[]': [selection.zipcode],
              transactionType: selection.transactionType === 'sale' ? 0 : 1,
              ...(isCreate
                ? { fromDate: from, toDate: to, 'order[createdAt]': 'asc' }
                : { fromUpdatedAt: from, toUpdatedAt: to, 'order[updatedAt]': 'asc' }),
              sortMode: 'property',
              page: number,
              itemsPerPage: pageSize
            })
          );
          if (!result.success)
            throw failure('invalid_response', 'Melo returned an invalid properties page.');
          const collection = result.data;
          total ??= collection['hydra:totalItems'];
          if (total > pageLimit * pageSize)
            throw failure('page_limit', 'Over 300 properties matched this poll window.');
          if (collection['hydra:totalItems'] !== total)
            throw failure(
              'inconsistent_page',
              'The Melo properties collection changed during pagination.'
            );
          for (const row of collection['hydra:member']) {
            const created = Date.parse(row.createdAt);
            const updated = Date.parse(row.updatedAt);
            const at = isCreate ? created : updated;
            if (seen.has(row.uuid) || at < since || at > now)
              throw failure(
                'inconsistent_page',
                'Melo returned a duplicate property or a row outside the requested window.'
              );
            seen.add(row.uuid);
            // Indexing a new property is a creation, not a separate update.
            if (!isCreate && updated <= created) continue;
            const eventTime = new Date(at).toISOString();
            const eventId = `${kind}:${row.uuid}:${eventTime}`;
            events.push({
              idempotencyKey: eventId,
              payload: {
                ...selection,
                kind,
                eventId,
                propertyId: row.uuid,
                title: row.title ?? null,
                price: row.price ?? null,
                createdAt: row.createdAt,
                updatedAt: row.updatedAt,
                eventTime
              }
            });
          }
          if (!collection['hydra:view']?.['hydra:next']) {
            if (seen.size !== total)
              throw failure(
                'inconsistent_page',
                'Melo returned fewer properties than expected.'
              );
            break;
          }
          if (number === pageLimit || seen.size >= total)
            throw failure(
              'inconsistent_page',
              'Melo returned unexpected properties pagination.'
            );
        }
      }
      return { events };
    }
  })
  .routingMatchers(async ({ auth, config }) => [
    {
      environment: config.environment,
      account: createHash('sha256')
        .update('melo:property-poll:')
        .update(auth.token)
        .digest('hex')
    }
  ])
  .build();

const propertyTriggerDefinitions = [
  ['property.created', 'property_created', 'Property Created'],
  ['property.updated', 'property_updated', 'Property Updated']
] as const;

export const propertyTriggers = propertyTriggerDefinitions.map(([kind, key, name]) => {
  const input = eventSchema.extend({ kind: z.literal(kind) });
  return SlateTrigger.create(spec, {
    key,
    name,
    description:
      'Receive a property and its latest details when a matching API timestamp is observed.'
  })
    .triggerGroup(propertyEvents)
    .input(input)
    .output(output)
    .eventAttributes(['propertyId', 'zipcode', 'transactionType'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { kind, eventId, ...output } }) => ({
      type: kind,
      id: eventId,
      output
    }))
    .build();
});
