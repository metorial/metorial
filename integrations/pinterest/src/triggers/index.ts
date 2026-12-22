import {
  allOf,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const PAGE_SIZE = 250;
const MAX_PAGES = 4;
const id = z.string().regex(/^[1-9]\d{0,17}$/);
const bookmarkSchema = z.string().min(1).max(8192);
const selectionSchema = z.object({
  adAccountId: id.describe('Ad account ID from List Ad Accounts.')
});
const accountsSchema = z.object({
  items: z.array(z.object({ id, name: z.string() })).max(PAGE_SIZE),
  bookmark: bookmarkSchema.nullish()
});
const outputSchema = z.object({
  adAccountId: id,
  campaignId: id,
  name: z.string(),
  status: z.string(),
  createdAt: z.iso.datetime()
});
const eventSchema = outputSchema.extend({ type: z.literal('campaign.created') });
const pageSchema = z.object({
  bookmark: bookmarkSchema.nullish(),
  items: z
    .array(
      z.object({
        id,
        ad_account_id: id,
        name: z.string(),
        status: z.string(),
        created_time: z.number().int().min(0).max(253402300799)
      })
    )
    .max(PAGE_SIZE)
});
const stateSchema = z.object({
  adAccountId: id,
  highWater: id.nullable(),
  scan: z
    .object({
      baseline: z.boolean(),
      newest: id.nullable(),
      previous: id.nullable(),
      bookmarks: z.array(bookmarkSchema).min(1).max(8)
    })
    .nullable()
});
const fail = (message: string): never => {
  throw createApiServiceError(message);
};

async function getAccountId(client: Client, selection: unknown) {
  const { adAccountId } = parseWithServiceError(
    selectionSchema,
    selection,
    'Select one Pinterest ad account.'
  );
  const account = parseWithServiceError(
    z.object({ id }),
    await client.getAdAccount(adAccountId),
    'Pinterest did not return the selected ad account.'
  );
  if (account.id !== adAccountId) fail('Pinterest returned a different ad account.');
  return adAccountId;
}

export const campaignEvents = triggerGroup(spec, {
  key: 'campaign_events',
  name: 'Pinterest Campaign Events',
  description: 'Checks a Pinterest ad account for newly added campaigns.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client({ token: ctx.auth.token });
      const adAccountId = await getAccountId(client, ctx.input.selection);
      const existing =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Pinterest campaign checkpoint is invalid.'
            );
      if (existing && existing.adAccountId !== adAccountId) {
        fail('The saved Pinterest campaign checkpoint belongs to a different ad account.');
      }

      const baseline = existing?.scan?.baseline ?? existing == null;
      const highWater = existing?.highWater ?? null;
      const bookmarks = [...(existing?.scan?.bookmarks ?? [])];
      let newest = existing?.scan?.newest ?? null;
      let previous = existing?.scan?.previous ?? null;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let i = 0; i < MAX_PAGES; i++) {
        const page = parseWithServiceError(
          pageSchema,
          await client.listCampaigns(adAccountId, {
            bookmark: bookmarks.at(-1),
            pageSize: PAGE_SIZE,
            orderBy: 'DESCENDING'
          }),
          'Pinterest returned an invalid campaign listing.'
        );
        for (const campaign of page.items) {
          if (campaign.ad_account_id !== adAccountId)
            fail('Pinterest returned a campaign from a different ad account.');
          if (previous != null && BigInt(campaign.id) >= BigInt(previous)) {
            fail('Pinterest returned campaigns outside descending ID order.');
          }
          previous = campaign.id;
          newest ??= campaign.id;
          if (baseline || (highWater != null && BigInt(campaign.id) <= BigInt(highWater))) {
            const checkpoint =
              highWater == null || BigInt(newest) > BigInt(highWater) ? newest : highWater;
            return {
              events,
              updatedState: { adAccountId, highWater: checkpoint, scan: null }
            };
          }
          events.push({
            idempotencyKey: `${adAccountId}:${campaign.id}`,
            payload: {
              type: 'campaign.created',
              adAccountId,
              campaignId: campaign.id,
              name: campaign.name,
              status: campaign.status,
              createdAt: new Date(campaign.created_time * 1000).toISOString()
            }
          });
        }
        if (!page.bookmark) {
          return {
            events,
            updatedState: { adAccountId, highWater: newest ?? highWater, scan: null }
          };
        }
        if (bookmarks.includes(page.bookmark)) fail('Pinterest repeated a campaign bookmark.');
        bookmarks.push(page.bookmark);
        if (bookmarks.length > 8) bookmarks.shift();
      }
      return {
        events,
        updatedState: {
          adAccountId,
          highWater,
          scan: { baseline, newest, previous, bookmarks }
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = new Client({ token: ctx.auth.token });
    const accounts = parseWithServiceError(
      accountsSchema,
      await client.listAdAccounts({ pageSize: PAGE_SIZE }),
      'Pinterest returned an invalid ad-account listing.'
    );
    return accounts.items.map(account => ({ adAccountId: account.id }));
  })
  .selectionOptions({
    adAccountId: {
      list: async ctx => {
        const bookmark =
          ctx.input.pageToken == null
            ? undefined
            : parseWithServiceError(
                bookmarkSchema,
                ctx.input.pageToken,
                'Invalid Pinterest ad-account bookmark.'
              );
        const client = new Client({ token: ctx.auth.token });
        const page = parseWithServiceError(
          accountsSchema,
          await client.listAdAccounts({ bookmark, pageSize: PAGE_SIZE }),
          'Pinterest returned an invalid ad-account listing.'
        );
        const query = ctx.input.query?.toLowerCase();
        return {
          options: page.items
            .filter(
              account =>
                !query ||
                account.name.toLowerCase().includes(query) ||
                account.id.includes(query)
            )
            .map(account => ({ value: account.id, label: account.name })),
          nextPageToken: page.bookmark ?? null
        };
      }
    }
  })
  .build();

export const campaignCreated = SlateTrigger.create(spec, {
  key: 'campaign_created',
  name: 'Pinterest Campaign Created',
  description: 'Runs when a new campaign appears in the selected ad account.'
})
  .triggerGroup(campaignEvents)
  .scopes(allOf('ads:read'))
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['adAccountId', 'campaignId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: output.campaignId, output }))
  .build();
