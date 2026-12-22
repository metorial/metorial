import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const eventSchema = z.object({
  campaignId: z.string(),
  campaignName: z.string(),
  dateAdded: z.string()
});
const stateSchema = z.object({ completed: z.array(z.string()) });

export let campaignEvents = triggerGroup(spec, {
  key: 'campaign_events',
  name: 'Campaign Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? undefined
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Campaign Cleaner checkpoint is invalid.'
            );
      let campaigns = await new Client({ token: ctx.auth.token }).getCampaignList();
      let done = campaigns.filter(campaign => campaign.status === 'completed');
      let known = new Set(state?.completed);
      return {
        events: state
          ? done
              .filter(campaign => !known.has(campaign.id))
              .map(campaign => ({
                payload: {
                  campaignId: campaign.id,
                  campaignName: campaign.campaignName,
                  dateAdded: campaign.dateAdded
                },
                idempotencyKey: campaign.id
              }))
          : [],
        updatedState: { completed: done.map(campaign => campaign.id) }
      };
    }
  })
  .build();

export let campaignCompleted = SlateTrigger.create(spec, {
  key: 'campaign_completed',
  name: 'Campaign Completed'
})
  .triggerGroup(campaignEvents)
  .input(eventSchema)
  .output(eventSchema)
  .matches(() => true)
  .map(async ({ input }) => ({
    type: 'campaign.completed',
    id: input.campaignId,
    output: input
  }))
  .build();
