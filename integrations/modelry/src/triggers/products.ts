import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const limit = 10;
const maxPending = 5000;
const productId = z.string().min(1).max(128);
const eventSchema = z.object({
  productId,
  sku: z.string().nullable(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true })
});
const openScan = z.object({
  through: z.int().nonnegative(),
  nextPage: z.int().min(2),
  total: z.int().nonnegative(),
  pages: z.int().positive(),
  anchorIds: z.array(productId).min(1).max(pageSize),
  oldest: z.int(),
  pending: z.array(eventSchema).max(maxPending)
});
const checkpoint = z.object({ checkedAt: z.int().nonnegative(), scan: openScan.optional() });
const pageMetadata = z.object({
  page: z.int().positive(),
  total_pages: z.int().nonnegative(),
  total_records: z.int().nonnegative()
});
const key = (product: z.infer<typeof eventSchema>) =>
  JSON.stringify([product.productId, product.createdAt]);

export const productEvents = triggerGroup(spec, {
  key: 'products',
  name: 'Products',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    { credentialScope: createHash('sha256').update(auth.token).digest('base64url') }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const state = parseWithServiceError(
        checkpoint.nullish(),
        ctx.input.state,
        'The saved Modelry product checkpoint is invalid.'
      );
      const now = Date.now();
      if (state && now < state.checkedAt) return { events: [] };
      const client = new Client(ctx.auth);
      const load = async (page: number) => {
        // The API documents newest-first as its default product ordering.
        const response = await client.listProducts({ page, perPage: pageSize }, true);
        const meta = parseWithServiceError(
          pageMetadata,
          response.meta,
          'Modelry did not return valid product pagination.'
        );
        if (
          meta.page !== page ||
          response.data.length > pageSize ||
          (page < meta.total_pages && response.data.length !== pageSize) ||
          (page >= meta.total_pages &&
            (page - 1) * pageSize + response.data.length !== meta.total_records)
        ) {
          throw createApiServiceError('Modelry returned an incomplete product page.');
        }
        const rows = response.data.map(row =>
          parseWithServiceError(
            eventSchema,
            {
              productId: row.id,
              sku: row.attributes.sku ?? null,
              title: row.attributes.title ?? null,
              createdAt: row.attributes.createdAt
            },
            'Modelry returned a product without a valid ID or creation date.'
          )
        );
        return { rows, meta };
      };
      if (!state) {
        await load(1);
        return { events: [], updatedState: { checkedAt: now } };
      }

      let scan = state.scan;
      let remaining = limit;
      if (scan) {
        const anchor = await load(scan.nextPage - 1).catch(error => {
          if (getUpstreamErrorStatus(error) === 404) return null;
          throw error;
        });
        remaining--;
        if (
          !anchor ||
          scan.total !== anchor.meta.total_records ||
          scan.pages !== anchor.meta.total_pages ||
          JSON.stringify(scan.anchorIds) !==
            JSON.stringify(anchor.rows.map(row => row.productId))
        ) {
          scan = undefined;
        }
      }
      const through = scan?.through ?? now;
      const pending = new Map(scan?.pending.map(item => [item.productId, item]));
      let nextPage = scan?.nextPage ?? 1;
      let total = scan?.total ?? 0;
      let pages = scan?.pages ?? 0;
      let oldest = scan?.oldest ?? Number.MAX_SAFE_INTEGER;
      let anchorIds: string[] = [];

      for (; remaining > 0; remaining--) {
        const { rows, meta } = await load(nextPage);
        if (nextPage !== 1 && (total !== meta.total_records || pages !== meta.total_pages)) {
          return { events: [], updatedState: { checkedAt: state.checkedAt } };
        }
        total = meta.total_records;
        pages = meta.total_pages;
        anchorIds = rows.map(row => row.productId);
        for (const row of rows) {
          const created = Date.parse(row.createdAt);
          if (created > oldest) {
            throw createApiServiceError(
              'Modelry did not list products in newest-first order.'
            );
          }
          oldest = created;
          if (created >= state.checkedAt && created < through) {
            if (pending.has(row.productId))
              throw createApiServiceError('Modelry repeated a product during pagination.');
            pending.set(row.productId, row);
            if (pending.size > maxPending) {
              throw createApiServiceError(
                'The Modelry product creation window contains over 5,000 new products.'
              );
            }
          }
        }
        if (oldest < state.checkedAt || nextPage >= pages) {
          return {
            events: [...pending.values()]
              .reverse()
              .map(payload => ({ payload, idempotencyKey: key(payload) })),
            updatedState: { checkedAt: through }
          };
        }
        nextPage++;
      }
      return {
        events: [],
        updatedState: {
          checkedAt: state.checkedAt,
          scan: {
            through,
            nextPage,
            total,
            pages,
            oldest,
            anchorIds,
            pending: [...pending.values()]
          }
        }
      };
    }
  })
  .build();

export const productCreated = SlateTrigger.create(spec, {
  key: 'product_created',
  name: 'Product Created'
})
  .triggerGroup(productEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['productId', 'sku'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({ type: 'product.created', id: key(input), output: input }))
  .build();
