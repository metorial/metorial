import { createHash } from 'node:crypto';
import { SlateTrigger, triggerGroup } from '@slates/provider';
import { z } from 'zod';
import { MailchimpClient } from '../lib/client';
import { mailchimpServiceError } from '../lib/errors';
import { spec } from '../spec';

const listIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const memberIdSchema = z.string().regex(/^[a-fA-F0-9]{32}$/);
const timestampSchema = z.iso.datetime({ offset: true });
const accountIdSchema = z.string().min(1).max(128);
const selectionSchema = z.object({
  listId: listIdSchema.meta({
    title: 'Audience',
    description: 'The Mailchimp audience to watch for email subscription activity.'
  })
});
const audienceTokenSchema = z.object({ page: z.number().int().min(1).max(19) });
const audiencePageSchema = z.object({
  lists: z.array(z.object({ id: listIdSchema, name: z.string().min(1) })),
  total_items: z.number().int().nonnegative()
});
const candidatePageSize = 1000;
const scanTimeSchema = z.number().int().min(1000).max(8_640_000_000_000_000).multipleOf(1000);
const scanSchema = z
  .object({
    lower: scanTimeSchema,
    upper: scanTimeSchema,
    scanEnd: scanTimeSchema,
    sliceStart: scanTimeSchema,
    sliceEnd: scanTimeSchema,
    seen: z.array(memberIdSchema).max(candidatePageSize)
  })
  .refine(
    scan =>
      scan.lower < scan.upper &&
      scan.upper <= scan.scanEnd &&
      scan.lower <= scan.sliceStart &&
      scan.sliceStart < scan.sliceEnd &&
      scan.sliceEnd <= scan.scanEnd
  );
const stateSchema = z
  .object({
    serverPrefix: z.string(),
    accountId: accountIdSchema,
    listId: listIdSchema,
    through: timestampSchema.optional(),
    startedAt: timestampSchema.optional(),
    optInThrough: timestampSchema.optional(),
    unsubscribeThrough: timestampSchema.optional(),
    unsubscribeScan: scanSchema.optional()
  })
  .refine(state => Boolean(state.through || state.startedAt));
const memberSchema = z.object({
  list_id: listIdSchema.optional(),
  id: memberIdSchema,
  contact_id: z.string().nullish(),
  email_address: z.string().nullish(),
  email_type: z.string().nullish(),
  status: z.string().min(1),
  timestamp_opt: z.union([timestampSchema, z.literal('')]).nullish(),
  last_changed: timestampSchema.optional(),
  merge_fields: z.record(z.string(), z.unknown()).nullish()
});
const memberPageSchema = z.object({
  list_id: listIdSchema,
  members: z.array(memberSchema),
  total_items: z.number().int().nonnegative()
});
const activitySchema = z
  .object({
    list_id: listIdSchema,
    email_id: memberIdSchema,
    total_items: z.number().int().nonnegative().optional(),
    activity: z
      .array(
        z.object({
          action: z.string(),
          timestamp: timestampSchema,
          campaign_id: z.string().nullish()
        })
      )
      .max(50)
      .optional()
  })
  .refine(value => value.activity !== undefined || value.total_items === 0);
const eventTypes = ['subscribe', 'unsubscribe'] as const;
const eventSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.enum(eventTypes),
  firedAt: timestampSchema,
  listId: listIdSchema,
  contactId: z.string().min(1),
  memberId: memberIdSchema,
  email: z.string().min(1),
  emailType: z.string().optional(),
  action: z.literal('unsub').optional(),
  campaignId: z.string().optional(),
  mergeFields: z.record(z.string(), z.string())
});

const minute = 60_000;
const visibilityDelay = 5 * minute;
const overlap = 30 * minute;
const maximumHistory = 24 * 60 * minute;
const maximumOptInPages = 5;
const unsubscribeActivityBudget = 25;
type UnsubscribeScan = z.infer<typeof scanSchema>;
type Event = z.infer<typeof eventSchema>;
type Warn = (reason: string) => void;

const accountIdentity = async (client: MailchimpClient, serverPrefix: string) => {
  let answer = z
    .object({ account_id: accountIdSchema })
    .safeParse(await client.getAccountInfo());
  if (!answer.success) throw mailchimpServiceError('Mailchimp did not return an account ID.');
  return { serverPrefix: serverPrefix.toLowerCase(), accountId: answer.data.account_id };
};

const readMemberPage = async (
  client: MailchimpClient,
  listId: string,
  params: Parameters<MailchimpClient['getAudienceSubscriptionMembers']>[1]
) => {
  let response = memberPageSchema.safeParse(
    await client.getAudienceSubscriptionMembers(listId, params)
  );
  if (!response.success || response.data.members.length > params.count)
    throw mailchimpServiceError('Mailchimp returned an invalid audience member page.');
  let { list_id, members, total_items } = response.data;
  if (list_id !== listId || members.some(row => row.list_id && row.list_id !== listId))
    throw mailchimpServiceError('Mailchimp returned records for a different audience.');
  return { members, total: total_items };
};
const listOptInMembers = async (
  client: MailchimpClient,
  listId: string,
  since: string,
  before: string,
  warn: Warn
) => {
  let count = 1000;
  let members = new Map<string, z.infer<typeof memberSchema>>();
  let offset = 0;
  for (let page = 0; page < maximumOptInPages; page++) {
    let { members: rows, total } = await readMemberPage(client, listId, {
      filter: { kind: 'opt_in', before },
      count,
      offset,
      since
    });
    for (let member of rows) members.set(member.id, member);
    offset += rows.length;
    if (offset >= total) return [...members.values()];
    if (!rows.length)
      throw mailchimpServiceError(
        'Mailchimp stopped paging before returning all audience members.'
      );
  }
  warn('mailchimp_opt_in_page_limit');
  throw mailchimpServiceError(
    'The Mailchimp subscription poll limit was reached; the checkpoint was not advanced.'
  );
};

const makeEvent = (input: {
  accountId: string;
  listId: string;
  member: z.infer<typeof memberSchema>;
  email: string;
  firedAt: string;
  eventType: (typeof eventTypes)[number];
  campaignId?: string;
}) => {
  let { accountId, listId, member, email, firedAt, eventType, campaignId } = input;
  let contactId = member.contact_id || member.id;
  let eventId = createHash('sha256')
    .update(
      JSON.stringify([accountId, listId, contactId, eventType, firedAt, campaignId ?? ''])
    )
    .digest('hex');
  return {
    eventId,
    eventType,
    firedAt,
    listId,
    contactId,
    memberId: member.id,
    email,
    emailType: member.email_type || undefined,
    ...(eventType === 'unsubscribe' && {
      action: 'unsub' as const,
      campaignId
    }),
    mergeFields: Object.fromEntries(
      Object.entries(member.merge_fields ?? {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    )
  };
};

const iso = (time: number) => new Date(time).toISOString();
const inWindow = (timestamp: string, lower: number, upper: number) => {
  let time = Date.parse(timestamp);
  return time > lower && time < upper;
};
const windowStart = (previous: number, upper: number, warn: Warn) => {
  if (previous - overlap < upper - maximumHistory)
    warn('mailchimp_subscription_poll_history_limit');
  return Math.max(previous - overlap, upper - maximumHistory);
};

const pollOptIns = async (
  client: MailchimpClient,
  accountId: string,
  listId: string,
  lower: number,
  upper: number,
  warn: Warn
) => {
  let events: Event[] = [];
  let members = await listOptInMembers(client, listId, iso(lower), iso(upper), warn);
  for (let member of members) {
    if (
      member.status !== 'subscribed' ||
      !member.email_address ||
      !member.timestamp_opt ||
      !inWindow(member.timestamp_opt, lower, upper)
    )
      continue;
    events.push(
      makeEvent({
        accountId,
        listId,
        member,
        email: member.email_address,
        firedAt: iso(Date.parse(member.timestamp_opt)),
        eventType: 'subscribe'
      })
    );
  }
  return { events, through: iso(upper) };
};

const pollUnsubscribes = async (
  client: MailchimpClient,
  accountId: string,
  listId: string,
  scan: UnsubscribeScan
): Promise<{ events: Event[]; scan?: UnsubscribeScan; through?: string }> => {
  // Use one complete slice per poll. Offsets into the changing member list
  // cannot safely resume a partial scan, even with an explicit sort.
  let { members, total } = await readMemberPage(client, listId, {
    filter: {
      kind: 'unsubscribe',
      // The API's "after" bound is exclusive; include the split second,
      // then enforce the exact half-open slice on returned timestamps.
      changedAfter: iso(scan.sliceStart - 1000),
      changedBefore: iso(scan.sliceEnd)
    },
    count: candidatePageSize,
    offset: 0,
    since: iso(scan.lower)
  });
  if (total > candidatePageSize) {
    let sliceEnd =
      scan.sliceStart + Math.floor((scan.sliceEnd - scan.sliceStart) / 2000) * 1000;
    if (sliceEnd === scan.sliceStart)
      throw mailchimpServiceError(
        'Too many Mailchimp audience members changed in the same time slice to safely check for unsubscribes.'
      );
    return { events: [], scan: { ...scan, sliceEnd } };
  }
  if (members.length !== total || new Set(members.map(member => member.id)).size !== total)
    throw mailchimpServiceError('Mailchimp did not return a complete audience member slice.');

  let seen = new Set(scan.seen);
  let candidates = members.filter(member => {
    if (!member.last_changed)
      throw mailchimpServiceError('Mailchimp did not return a member change timestamp.');
    let changed = Date.parse(member.last_changed);
    return changed >= scan.sliceStart && changed < scan.sliceEnd;
  });
  let pending = candidates.filter(member => !seen.has(member.id));
  let events: Event[] = [];
  for (let member of pending.slice(0, unsubscribeActivityBudget)) {
    seen.add(member.id);
    if (member.status !== 'unsubscribed' || !member.email_address) continue;
    let result = activitySchema.safeParse(
      await client.getMemberUnsubscribeActivity(listId, member.id)
    );
    if (
      !result.success ||
      result.data.list_id !== listId ||
      result.data.email_id !== member.id
    )
      throw mailchimpServiceError('Mailchimp returned invalid or mismatched member activity.');
    for (let activity of result.data.activity ?? []) {
      if (activity.action !== 'unsub' || !inWindow(activity.timestamp, scan.lower, scan.upper))
        continue;
      events.push(
        makeEvent({
          accountId,
          listId,
          member,
          email: member.email_address,
          firedAt: iso(Date.parse(activity.timestamp)),
          eventType: 'unsubscribe',
          campaignId: activity.campaign_id || undefined
        })
      );
    }
  }
  if (pending.length > unsubscribeActivityBudget) {
    return {
      events,
      scan: { ...scan, seen: candidates.map(member => member.id).filter(id => seen.has(id)) }
    };
  }
  if (scan.sliceEnd < scan.scanEnd) {
    return {
      events,
      scan: { ...scan, sliceStart: scan.sliceEnd, sliceEnd: scan.scanEnd, seen: [] }
    };
  }
  return { events, through: iso(scan.upper) };
};

export let audienceEvents = triggerGroup(spec, {
  key: 'audience_events',
  name: 'Audience Subscription Events',
  description: 'Watch recorded email opt-ins and unsubscribes in a Mailchimp audience.',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    listId: {
      list: async ctx => {
        let token = audienceTokenSchema.safeParse(ctx.input.pageToken);
        if (ctx.input.pageToken != null && !token.success)
          throw mailchimpServiceError('Invalid Mailchimp audience page token.');
        let page = token.success ? token.data.page : 0;
        let offset = page * 100;
        let result = audiencePageSchema.safeParse(
          await new MailchimpClient(ctx.auth).getLists({
            count: 100,
            offset,
            fields: 'lists.id,lists.name,total_items'
          })
        );
        if (!result.success)
          throw mailchimpServiceError('Mailchimp returned an invalid audience page.');
        let search = ctx.input.query?.trim().toLowerCase();
        let options = [...new Map(result.data.lists.map(list => [list.id, list])).values()]
          .filter(
            list =>
              !search ||
              list.name.toLowerCase().includes(search) ||
              list.id.toLowerCase() === search
          )
          .map(list => ({ label: list.name, value: list.id }));
        let more = offset + 100 < result.data.total_items;
        if (more && page === 19) ctx.warn('mailchimp_audience_picker_page_limit');
        return { options, nextPageToken: more && page < 19 ? { page: page + 1 } : null };
      }
    }
  })
  .routingMatchers(async ctx => [
    await accountIdentity(new MailchimpClient(ctx.auth), ctx.auth.serverPrefix)
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let selection = selectionSchema.safeParse(ctx.input.selection);
      if (!selection.success)
        throw mailchimpServiceError('Select a Mailchimp audience to watch.');
      let { listId } = selection.data;
      let client = new MailchimpClient(ctx.auth);
      let identity = await accountIdentity(client, ctx.auth.serverPrefix);
      let state = stateSchema.safeParse(ctx.input.state);
      if (
        ctx.input.state != null &&
        (!state.success ||
          state.data.serverPrefix !== identity.serverPrefix ||
          state.data.accountId !== identity.accountId ||
          state.data.listId !== listId)
      ) {
        throw mailchimpServiceError(
          'The saved checkpoint does not match the Mailchimp account and audience.'
        );
      }
      let scanEnd = Math.floor(Date.now() / 1000) * 1000;
      let upper = scanEnd - visibilityDelay;
      let saved = state.data;
      let startedAt = saved?.startedAt ?? saved?.through ?? iso(scanEnd);
      let optInThrough = saved?.optInThrough ?? saved?.through;
      let unsubscribeThrough = saved?.unsubscribeThrough ?? saved?.through;
      let unsubscribeScan = saved?.unsubscribeScan;
      let warn = (code: string) => ctx.warn(code);
      if (
        !unsubscribeScan &&
        (!unsubscribeThrough || Date.parse(unsubscribeThrough) < upper)
      ) {
        let lower = windowStart(Date.parse(unsubscribeThrough ?? startedAt), upper, warn);
        unsubscribeScan = {
          lower,
          upper,
          scanEnd,
          sliceStart: lower,
          sliceEnd: scanEnd,
          seen: []
        };
      }
      let [optIns, unsubscribes] = await Promise.allSettled([
        !optInThrough || Date.parse(optInThrough) < upper
          ? pollOptIns(
              client,
              identity.accountId,
              listId,
              windowStart(Date.parse(optInThrough ?? startedAt), upper, warn),
              upper,
              warn
            )
          : undefined,
        unsubscribeScan
          ? pollUnsubscribes(client, identity.accountId, listId, unsubscribeScan)
          : undefined
      ]);
      let optInResult = optIns.status === 'fulfilled' ? optIns.value : undefined;
      let unsubscribeResult =
        unsubscribes.status === 'fulfilled' ? unsubscribes.value : undefined;
      if (!optInResult && !unsubscribeResult) {
        if (optIns.status === 'rejected') throw optIns.reason;
        if (unsubscribes.status === 'rejected') throw unsubscribes.reason;
        return { events: [] };
      }
      if (optIns.status === 'rejected') warn('mailchimp_opt_in_poll_failed');
      if (unsubscribes.status === 'rejected') warn('mailchimp_unsubscribe_poll_failed');
      if (unsubscribeResult) unsubscribeScan = unsubscribeResult.scan;

      let events = new Map(
        [...(optInResult?.events ?? []), ...(unsubscribeResult?.events ?? [])].map(event => [
          event.eventId,
          event
        ])
      );
      return {
        events: [...events.values()]
          .filter(payload => saved && Date.parse(payload.firedAt) >= Date.parse(startedAt))
          .sort(
            (a, b) => a.firedAt.localeCompare(b.firedAt) || a.eventId.localeCompare(b.eventId)
          )
          .map(payload => ({ idempotencyKey: payload.eventId, payload })),
        updatedState: {
          ...identity,
          listId,
          startedAt,
          optInThrough: optInResult?.through ?? optInThrough,
          unsubscribeThrough: unsubscribeResult?.through ?? unsubscribeThrough,
          unsubscribeScan
        }
      };
    }
  })
  .build();

export let matchesAudienceEvent = (type: (typeof eventTypes)[number], payload: unknown) =>
  eventSchema.safeParse(payload).data?.eventType === type;

const audienceTrigger = (
  type: (typeof eventTypes)[number],
  key: string,
  name: string,
  description: string
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(audienceEvents)
    .input(eventSchema)
    .output(eventSchema.omit({ eventId: true, eventType: true }))
    .eventAttributes(['listId', 'contactId', 'memberId', 'campaignId'])
    .matches(payload => matchesAudienceEvent(type, payload))
    .map(async ctx => {
      let { eventId, eventType, ...output } = ctx.input;
      return { id: eventId, type: `audience.${eventType}`, output };
    })
    .build();

export let audienceTriggers = [
  audienceTrigger(
    'subscribe',
    'contact_subscribed',
    'Contact Subscribed',
    'A confirmed email opt-in is recorded for a contact who is subscribed to the audience.'
  ),
  audienceTrigger(
    'unsubscribe',
    'contact_unsubscribed',
    'Contact Unsubscribed',
    'An email unsubscribe appears in the activity of a contact who is unsubscribed from the audience.'
  )
];
