import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { MoosendClient } from '../lib/client';
import { spec } from '../spec';

const type = 'campaign.sent';
const identity = (token: string) => ({
  // Moosend documents a unique key per account but no current-account ID.
  accountKeyFingerprint: createHash('sha256')
    .update('moosend:campaign-events:')
    .update(token.trim())
    .digest('hex')
});
const stateSchema = z
  .object({
    since: z.iso.datetime(),
    accountKeyFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    pending: z
      .object({ until: z.iso.datetime(), page: z.number().int().positive() })
      .optional()
  })
  .refine(({ since, pending }) => !pending || Date.parse(pending.until) > Date.parse(since));
const eventSchema = z.object({
  type: z.literal(type),
  campaignId: z.string().min(1),
  name: z.string(),
  subject: z.string(),
  deliveredAt: z.iso.datetime(),
  mailingListIds: z.array(z.string())
});
const outputSchema = eventSchema.omit({ type: true });
const eventKey = (event: z.infer<typeof eventSchema>) =>
  `${event.type}:${event.campaignId}:${event.deliveredAt}`;
const providerDate = z.union([
  z.string().regex(/^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/),
  z.iso.datetime({ offset: true })
]);
const pageSchema = z.object({
  Paging: z.object({
    CurrentPage: z.number().int().positive(),
    TotalPageCount: z.number().int().nonnegative()
  }),
  Campaigns: z.array(
    z
      .object({
        Status: z.number().int(),
        DeliveredOn: providerDate.nullish()
      })
      .passthrough()
  )
});
const sentCampaignSchema = z.object({
  ID: z.string().min(1),
  Name: z.string(),
  Subject: z.string(),
  MailingLists: z
    .array(z.object({ MailingList: z.object({ ID: z.string().min(1) }) }))
    .nullish()
});

export const campaignEvents = triggerGroup(spec, {
  key: 'campaign_events',
  name: 'Campaign Events',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const account = identity(ctx.auth.token);
      const state =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Moosend polling state is invalid.'
            );
      if (!state || state.accountKeyFingerprint !== account.accountKeyFingerprint)
        return {
          events: [],
          updatedState: { ...account, since: new Date(Date.now()).toISOString() }
        };
      const { since, pending } = state;
      const end = pending?.until ?? new Date(Date.now() - 120_000).toISOString();
      const from = Date.parse(since);
      const until = Date.parse(end);
      if (until <= from) return { events: [] };
      const client = new MoosendClient(ctx.auth);
      const events = new Map<string, z.infer<typeof eventSchema>>();
      const batch = (updatedState: z.infer<typeof stateSchema>) => ({
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState
      });
      // Check the ordering across this batch. The API has no snapshot cursor:
      // intervening sends can shift offsets and repeat records across batches.
      let previous = Number.POSITIVE_INFINITY;
      let page = pending?.page ?? 1;
      for (let remaining = 10; remaining > 0; remaining--, page++) {
        const result = parseWithServiceError(
          pageSchema,
          await client.getCampaigns(page, 1000, true),
          'Moosend returned invalid campaign polling data.'
        );
        if (result.Paging.CurrentPage !== page)
          throw createApiServiceError('Moosend returned an unexpected campaign page number.');
        let pastWindow = false;
        for (const campaign of result.Campaigns) {
          if (campaign.DeliveredOn == null) {
            if (campaign.Status === 3)
              throw createApiServiceError(
                'Moosend returned a sent campaign without its delivery time.'
              );
            continue;
          }
          const date = /^\/Date\((-?\d+)/.exec(campaign.DeliveredOn);
          const delivered = date ? Number(date[1]) : Date.parse(campaign.DeliveredOn);
          if (
            !Number.isFinite(delivered) ||
            Math.abs(delivered) > 8.64e15 ||
            delivered > previous
          )
            throw createApiServiceError(
              'Moosend returned invalid or out-of-order campaign delivery dates.'
            );
          previous = delivered;
          if (delivered < from) pastWindow = true;
          if (campaign.Status !== 3 || delivered < from || delivered >= until) continue;
          const sent = parseWithServiceError(
            sentCampaignSchema,
            campaign,
            'Moosend returned invalid sent campaign details.'
          );
          const event: z.infer<typeof eventSchema> = {
            type,
            campaignId: sent.ID,
            name: sent.Name,
            subject: sent.Subject,
            deliveredAt: new Date(delivered).toISOString(),
            mailingListIds: (sent.MailingLists ?? []).map(list => list.MailingList.ID)
          };
          events.set(eventKey(event), event);
        }
        if (pastWindow || page >= result.Paging.TotalPageCount)
          return batch({ ...account, since: end });
      }
      return batch({ ...account, since, pending: { until: end, page } });
    }
  })
  .routingMatchers(async ctx => [identity(ctx.auth.token)])
  .build();

export const campaignSent = SlateTrigger.create(spec, {
  key: 'campaign_sent',
  name: 'Campaign Sent'
})
  .triggerGroup(campaignEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['campaignId', 'mailingListIds'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: eventKey({ type, ...output }),
    output
  }))
  .build();
