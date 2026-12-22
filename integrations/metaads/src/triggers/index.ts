import {
  anyOf,
  assertNewPageToken,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { MetaAdsClient } from '../lib/client';
import { metaAdsServiceError } from '../lib/errors';
import { spec } from '../spec';

const MAX_PAGES = 4;
const WINDOW_SECONDS = 4 * 60 * 60;
const INGESTION_DELAY = 30 * 60;
const accountId = z.string().regex(/^act_[1-9]\d{0,31}$/);
const objectId = z.string().regex(/^[1-9]\d{0,31}$/);
const cursor = z.string().min(1).max(8192);
const time = z.number().int().min(0).max(253402300799);
const types = {
  create_campaign_group: 'campaign.created',
  create_campaign_legacy: 'campaign.created',
  create_ad_set: 'ad_set.created',
  create_ad: 'ad.created'
} as const;
const outputSchema = z.object({
  adAccountId: accountId,
  objectId,
  name: z.string().nullish(),
  createdAt: z.iso.datetime()
});
const eventSchema = outputSchema.extend({
  type: z.enum(['campaign.created', 'ad_set.created', 'ad.created'])
});
const activitySchema = z.object({
  event_type: z.enum([
    'create_campaign_group',
    'create_campaign_legacy',
    'create_ad_set',
    'create_ad'
  ]),
  event_time: z.iso
    .datetime({ offset: true })
    .or(z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d{4}$/)),
  object_id: objectId,
  object_name: z.string().nullish()
});
const pageSchema = z.object({
  data: z.array(z.object({ event_type: z.string() }).passthrough()).max(100),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: cursor.optional() }).optional()
    })
    .optional()
});
const stateSchema = z.object({
  adAccountId: accountId,
  through: time,
  window: z.number().int().min(1).max(WINDOW_SECONDS)
});

async function getAccount(client: MetaAdsClient, requested: string) {
  const account = parseWithServiceError(
    z.object({ id: accountId }),
    await client.getActivityAccount(),
    'Meta did not return the configured ad account.'
  );
  if (account.id !== requested)
    throw metaAdsServiceError('Meta returned a different ad account.');
  return account;
}

export const adAccountActivity = triggerGroup(spec, {
  key: 'ad_account_activity',
  name: 'Meta Ad Account Activity',
  description:
    'Checks the connected ad account’s activity history for new campaigns, ad sets, and ads.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const requested = parseWithServiceError(
        accountId,
        ctx.config.adAccountId,
        'Configure a Meta ad account ID beginning with act_.'
      );
      const client = new MetaAdsClient({
        token: ctx.auth.token,
        adAccountId: requested,
        apiVersion: ctx.config.apiVersion
      });
      const account = await getAccount(client, requested);
      const now = Math.floor(Date.now() / 1000);
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Meta ad activity checkpoint is invalid.'
            );
      if (!state)
        return {
          events: [],
          updatedState: { adAccountId: account.id, through: now, window: WINDOW_SECONDS }
        };
      if (state.adAccountId !== account.id || state.through > now) {
        throw metaAdsServiceError(
          'The saved Meta activity checkpoint does not match the connected ad account or time window.'
        );
      }
      const until = Math.min(now - INGESTION_DELAY, state.through + state.window);
      if (until <= state.through) return { events: [] };
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      const tokens = new Set<string>();
      let after: string | undefined;
      for (let i = 0; i < MAX_PAGES; i++) {
        const page = parseWithServiceError(
          pageSchema,
          await client.listActivities({
            since: state.through,
            until: until + 1,
            after,
            limit: 100
          }),
          'Meta returned an invalid activity page.'
        );
        for (const raw of page.data) {
          if (!Object.hasOwn(types, raw.event_type)) continue;
          const activity = parseWithServiceError(
            activitySchema,
            raw,
            'Meta returned an invalid creation activity.'
          );
          const at = Date.parse(activity.event_time);
          if (!Number.isFinite(at))
            throw metaAdsServiceError('Meta returned an invalid activity time.');
          const eventSecond = Math.floor(at / 1000);
          if (eventSecond <= state.through || eventSecond > until) continue;
          const type = types[activity.event_type];
          const key = `${account.id}:${type}:${activity.object_id}`;
          if (!events.has(key))
            events.set(key, {
              idempotencyKey: key,
              payload: {
                type,
                adAccountId: account.id,
                objectId: activity.object_id,
                name: activity.object_name,
                createdAt: new Date(at).toISOString()
              }
            });
        }
        if (!page.paging?.next)
          return {
            events: [...events.values()],
            updatedState: { ...state, through: until, window: WINDOW_SECONDS }
          };
        after = parseWithServiceError(
          cursor,
          page.paging.cursors?.after,
          'Meta omitted a continuation cursor.'
        );
        assertNewPageToken(tokens, after, () =>
          metaAdsServiceError('Meta repeated an activity cursor.')
        );
      }
      // Graph cursors must not be stored. Retry an earlier, smaller time slice
      // without emitting any events or moving past unread activities.
      if (until - state.through <= 1)
        throw metaAdsServiceError(
          'Too many Meta ad activities in one second to finish paging.'
        );
      return {
        events: [],
        updatedState: { ...state, window: Math.floor((until - state.through) / 2) }
      };
    }
  })
  .routingMatchers(async ctx => {
    const requested = parseWithServiceError(
      accountId,
      ctx.config.adAccountId,
      'Configure a Meta ad account ID beginning with act_.'
    );
    const client = new MetaAdsClient({
      token: ctx.auth.token,
      adAccountId: requested,
      apiVersion: ctx.config.apiVersion
    });
    return [{ adAccountId: (await getAccount(client, requested)).id }];
  })
  .build();

function created(key: string, name: string, type: z.infer<typeof eventSchema>['type']) {
  const input = eventSchema.extend({ type: z.literal(type) });
  return SlateTrigger.create(spec, {
    key,
    name,
    description: `Runs when Meta records: ${name.toLowerCase()}.`
  })
    .triggerGroup(adAccountActivity)
    .scopes(anyOf('ads_read', 'ads_management'))
    .input(input)
    .output(outputSchema)
    .eventAttributes(['adAccountId', 'objectId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { type, ...output } }) => ({ type, id: output.objectId, output }))
    .build();
}

export const campaignCreated = created(
  'campaign_created',
  'Campaign Created',
  'campaign.created'
);
export const adSetCreated = created('ad_set_created', 'Ad Set Created', 'ad_set.created');
export const adCreated = created('ad_created', 'Ad Created', 'ad.created');
