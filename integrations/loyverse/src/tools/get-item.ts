import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client, UUID_PATTERN } from '../lib/client';
import { itemSchema, mapItem } from '../lib/items';
import { spec } from '../spec';

export let getItem = SlateTool.create(spec, {
  name: 'Get Item',
  key: 'get_item',
  description: `Retrieve a product by its Loyverse item UUID, including variant details, pricing, and configuration. To look up a product by SKU, use list_variants.`,
  instructions: [
    'Filter list_variants by sku and use the returned itemId to retrieve the parent item.'
  ],
  tags: { readOnly: true }
})
  .input(
    z.object({
      itemId: z.string().describe('Loyverse item UUID from list_items or list_variants')
    })
  )
  .output(itemSchema)
  .handleInvocation(async ctx => {
    let itemId = ctx.input.itemId.trim();
    if (!UUID_PATTERN.test(itemId)) {
      throw createApiServiceError(
        'Provide a Loyverse item UUID as itemId. For a SKU, call list_variants with sku and use the returned itemId.',
        { reason: 'invalid_input' }
      );
    }
    let client = new Client({ token: ctx.auth.token });
    let item = await client.getItem(itemId);

    return {
      output: mapItem(item),
      message: `Retrieved item **${item.item_name}** with ${(item.variants ?? []).length} variant(s).`
    };
  })
  .build();
