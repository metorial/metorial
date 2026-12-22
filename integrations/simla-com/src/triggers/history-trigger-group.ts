import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const limit = 100;
const timestamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  .refine(value => z.iso.datetime().safeParse(`${value.replace(' ', 'T')}Z`).success);
const historyId = z.number().int().positive();
const outputSchema = z.object({
  historyId,
  entityId: historyId,
  createdAt: timestamp,
  field: z.string().optional(),
  source: z.string().optional(),
  site: z.string().optional(),
  created: z.boolean().optional(),
  deleted: z.boolean().optional(),
  oldValue: z.unknown().optional(),
  newValue: z.unknown().optional()
});
const rowIdentitySchema = z.object({
  id: historyId,
  createdAt: timestamp,
  order: z.unknown().optional(),
  customer: z.unknown().optional()
});
const changeSchema = outputSchema.pick({
  field: true,
  source: true,
  created: true,
  deleted: true,
  oldValue: true,
  newValue: true
});
const entitySchema = z.object({ id: historyId, site: z.unknown().optional() });
const batchSchema = z.object({
  history: z.array(z.unknown()).max(limit),
  generatedAt: timestamp
});
const stateSchema = z.object({
  version: z.literal(1),
  kind: z.enum(['order', 'customer']),
  subdomain: z.string(),
  startAt: timestamp,
  sinceId: historyId.optional()
});

const getMatcher = (value: string) => {
  const subdomain = value.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain)) {
    throw createApiServiceError(
      'Enter your Simla.com subdomain without a URL or domain suffix.'
    );
  }
  return { subdomain };
};

const getConfiguredSite = (site: string | undefined) => {
  if (site !== undefined && !site.trim()) {
    throw createApiServiceError('Enter a Simla.com store code or omit the store setting.');
  }
  return site;
};

const historyFamily = (
  kind: 'order' | 'customer',
  title: string,
  groupKey: 'order_history' | 'customer_history',
  triggerKey: 'order_changed' | 'customer_changed'
) => {
  const eventSchema = outputSchema.extend({ kind: z.literal(kind), subdomain: z.string() });
  const id = (event: z.infer<typeof eventSchema>) =>
    `${event.subdomain}:${kind}:${event.historyId}`;
  const group = triggerGroup(spec, {
    key: groupKey,
    name: `${title} History`,
    description: `Read change history for ${title.toLowerCase()} records visible to the API key.`,
    eventSchema
  })
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const site = getConfiguredSite(ctx.config.site);
        const { subdomain } = getMatcher(ctx.config.subdomain);
        const client = new Client({ token: ctx.auth.token, subdomain });
        const saved = stateSchema.safeParse(ctx.input.state);
        if (
          ctx.input.state != null &&
          (!saved.success || saved.data.subdomain !== subdomain || saved.data.kind !== kind)
        ) {
          throw createApiServiceError(
            'The Simla.com history checkpoint does not match this account and history type.'
          );
        }
        const state = saved.success ? saved.data : undefined;
        const filter = state?.sinceId
          ? { sinceId: state.sinceId }
          : state
            ? { startDate: state.startAt }
            : undefined;
        // The v5 reference recommends sinceId instead of page offsets for synchronization.
        const raw =
          kind === 'order'
            ? await client.getOrdersHistory(filter, undefined, limit)
            : await client.getCustomersHistory(filter, undefined, limit);
        const batch = batchSchema.safeParse(raw);
        if (!batch.success) {
          throw createApiServiceError('Simla.com returned an invalid history page.');
        }
        if (!state) {
          // Use the provider's clock, in the same format as the initial startDate filter.
          return {
            events: [],
            updatedState: { version: 1, kind, subdomain, startAt: batch.data.generatedAt }
          };
        }

        const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
        let lastId = state.sinceId ?? 0;
        for (const [index, rawRow] of batch.data.history.entries()) {
          const row = rowIdentitySchema.safeParse(rawRow);
          if (!row.success) {
            throw createApiServiceError('Simla.com returned an invalid history entry.');
          }
          // Accept an inclusive boundary as well as a strictly exclusive sinceId response.
          if (index === 0 && row.data.id === state.sinceId) continue;
          if (
            row.data.id <= lastId ||
            (!state.sinceId && row.data.createdAt < state.startAt)
          ) {
            throw createApiServiceError(
              'Simla.com returned history outside the requested cursor.'
            );
          }
          lastId = row.data.id;
          const entity = entitySchema.safeParse(row.data[kind]);
          const rowSite =
            entity.success && typeof entity.data.site === 'string' && entity.data.site.trim()
              ? entity.data.site
              : undefined;
          // A current record lookup cannot prove the historical store; filter
          // before reading change values and still advance the provider cursor.
          if (site !== undefined && (!entity.success || rowSite !== site)) continue;
          if (!entity.success) {
            throw createApiServiceError(
              'Simla.com returned a history entry without a record ID.'
            );
          }
          const change = changeSchema.safeParse(rawRow);
          if (!change.success) {
            throw createApiServiceError('Simla.com returned an invalid history entry.');
          }
          const payload: z.infer<typeof eventSchema> = {
            ...change.data,
            kind,
            subdomain,
            historyId: lastId,
            entityId: entity.data.id,
            createdAt: row.data.createdAt,
            site: rowSite
          };
          events.push({ payload, idempotencyKey: id(payload) });
        }
        return { events, updatedState: { ...state, sinceId: lastId || undefined } };
      }
    })
    .routingMatchers(async ctx => [getMatcher(ctx.config.subdomain)])
    .build();

  const trigger = SlateTrigger.create(spec, {
    key: triggerKey,
    name: `${title} Changed`,
    description: `Runs for each entry in the Simla.com ${title.toLowerCase()} change history.`
  })
    .triggerGroup(group)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['entityId', 'field', 'site'])
    .matches(payload => eventSchema.safeParse(payload).success)
    .map(async ({ input, config }) => {
      const site = getConfiguredSite(config.site);
      if (site !== undefined && input.site !== site) {
        throw createApiServiceError(
          'The Simla.com history event does not match the configured store.'
        );
      }
      const { kind: _kind, subdomain: _subdomain, ...output } = input;
      return { type: `${kind}.changed`, id: id(input), output };
    })
    .build();
  return { group, trigger };
};

export const { group: orderHistory, trigger: orderChanged } = historyFamily(
  'order',
  'Order',
  'order_history',
  'order_changed'
);
export const { group: customerHistory, trigger: customerChanged } = historyFamily(
  'customer',
  'Customer',
  'customer_history',
  'customer_changed'
);
