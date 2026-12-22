import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { EmeliaClient } from '../lib/client';
import { spec } from '../spec';

const objectId = z.string().regex(/^[0-9a-f]{24}$/i);
const selectionSchema = z.object({
  campaignId: objectId.describe('Multichannel campaign to watch.')
});
const campaignListSchema = z.object({
  campaigns: z.array(z.object({ _id: objectId, name: z.string() }))
});
const optionPageSize = 50;
const maxActivityPages = 15;
const kinds = z.enum(['MAIL_REPLIED', 'LINKEDIN_REPLIED']);
const outputSchema = z.object({
  id: objectId,
  campaignId: objectId,
  contactId: objectId.optional(),
  repliedAt: z.iso.datetime({ offset: true }),
  channel: z.enum(['email', 'linkedin']),
  reply: z.record(z.string(), z.unknown()).optional()
});
const pageSchema = z.object({
  activities: z
    .array(
      z.object({
        _id: objectId,
        date: outputSchema.shape.repliedAt,
        event: z.string().min(1),
        contact: z.object({ _id: objectId.optional() }).nullish(),
        reply: outputSchema.shape.reply
      })
    )
    .max(30)
});
const stateSchema = selectionSchema.extend({
  through: z.number().int().nonnegative(),
  seen: z.array(z.tuple([z.string(), z.number()])).max(4_000)
});
const minute = 60_000;
const overlap = 45 * minute;

export let campaignReplies = triggerGroup(spec, {
  key: 'campaign_replies',
  name: 'Campaign Replies',
  description:
    'Watch recorded first email and LinkedIn replies in a selected multichannel campaign.',
  selectionSchema,
  eventSchema: outputSchema
})
  .selectionOptions({
    campaignId: {
      list: async ({ auth, input }) => {
        let offset =
          input.pageToken == null
            ? 0
            : parseWithServiceError(
                z.number().int().positive().multipleOf(optionPageSize),
                input.pageToken,
                'Invalid Emelia campaign option page.'
              );
        let { campaigns } = parseWithServiceError(
          campaignListSchema,
          await new EmeliaClient(auth.token).listTriggerCampaigns(),
          'Emelia returned an invalid campaign list.'
        );
        let query = input.query?.trim().toLowerCase() ?? '';
        let options = [
          ...new Map(campaigns.map(campaign => [campaign._id, campaign])).values()
        ]
          .filter(
            campaign =>
              campaign.name.toLowerCase().includes(query) ||
              campaign._id.toLowerCase().includes(query)
          )
          .sort((a, b) => a._id.localeCompare(b._id));
        return {
          options: options.slice(offset, offset + optionPageSize).map(campaign => ({
            value: campaign._id,
            label: campaign.name || campaign._id
          })),
          nextPageToken:
            offset + optionPageSize < options.length ? offset + optionPageSize : null
        };
      }
    }
  })
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { campaignId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an Emelia multichannel campaign.'
      );
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Emelia reply checkpoint is invalid.'
            );
      if (state && state.campaignId !== campaignId)
        throw createApiServiceError(
          'The selected campaign does not match the saved reply checkpoint.'
        );
      let through = Date.now() - 10 * minute;
      if (state && through <= state.through) return { events: [] };
      let from = (state?.through ?? through) - overlap;
      let client = new EmeliaClient(ctx.auth.token);
      let seen = new Map(state?.seen);
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let last = Number.POSITIVE_INFINITY;
      for (let page = 0; page < maxActivityPages; page++) {
        let { activities } = parseWithServiceError(
          pageSchema,
          await client.listCampaignReplyActivity(campaignId, page),
          'Emelia returned an invalid campaign activity page.'
        );
        for (let row of activities) {
          let at = Date.parse(row.date);
          if (at > last)
            throw createApiServiceError(
              'Emelia campaign activity pages changed while paging.'
            );
          last = at;
          let event = kinds.safeParse(row.event);
          if (!event.success || at < from || at >= through) continue;
          let idempotencyKey = `${campaignId}:${row._id}`;
          if (seen.has(idempotencyKey)) continue;
          seen.set(idempotencyKey, at);
          if (state)
            events.push({
              idempotencyKey,
              payload: {
                id: row._id,
                campaignId,
                contactId: row.contact?._id,
                repliedAt: row.date,
                channel: event.data === 'MAIL_REPLIED' ? 'email' : 'linkedin',
                reply: row.reply
              }
            });
        }
        if (activities.length === 0 || last < from) {
          let retained = [...seen].filter(([, at]) => at >= through - overlap);
          if (retained.length > 4_000)
            throw createApiServiceError(
              'The Emelia reply window exceeded its deduplication limit.'
            );
          return { events, updatedState: { campaignId, through, seen: retained } };
        }
      }
      throw createApiServiceError('The Emelia reply window exceeded the activity page limit.');
    }
  })
  .build();

let replyTrigger = (key: string, name: string, channel: 'email' | 'linkedin') => {
  let inputSchema = outputSchema.extend({ channel: z.literal(channel) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(campaignReplies)
    .input(inputSchema)
    .output(outputSchema)
    .eventAttributes(['campaignId', 'contactId', 'channel'])
    .matches(payload => inputSchema.safeParse(payload).success)
    .map(async ({ input }) => ({
      type: `campaign.${channel}_replied`,
      id: `${input.campaignId}:${input.id}`,
      output: input
    }))
    .build();
};

export let campaignEmailReplied = replyTrigger(
  'campaign_email_replied',
  'Campaign Email Replied',
  'email'
);
export let campaignLinkedinReplied = replyTrigger(
  'campaign_linkedin_replied',
  'Campaign LinkedIn Replied',
  'linkedin'
);
