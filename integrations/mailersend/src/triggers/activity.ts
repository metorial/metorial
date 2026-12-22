import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  domainId: z
    .string()
    .regex(/^[A-Za-z0-9]+$/)
    .describe('Hashed MailerSend sending domain ID.')
});
const windowSeconds = 3600;
const visibilityLagSeconds = 300;
const limit = 100;
const maxPage = 1000;
const maxPendingWindows = Math.ceil(Math.log2(windowSeconds));
const stateSchema = selectionSchema
  .extend({
    from: z.number().int().positive(),
    to: z.number().int().positive().nullable(),
    page: z.number().int().min(1).max(maxPage),
    pendingEnds: z.array(z.number().int().positive()).max(maxPendingWindows).optional()
  })
  .refine(state => {
    let pending = state.pendingEnds ?? [];
    if (state.to === null) return state.page === 1 && pending.length === 0;
    let end = state.to;
    if (end <= state.from || end - state.from > windowSeconds) return false;
    for (let next of pending) {
      if (next <= end || next - state.from > windowSeconds) return false;
      end = next;
    }
    return true;
  });
const activitySchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  created_at: z.iso.datetime(),
  suppression_reason: z.string().nullish(),
  email: z
    .object({
      id: z.string().min(1),
      subject: z.string().nullable().optional(),
      recipient: z.object({ email: z.string() }).nullable().optional()
    })
    .nullable()
    .optional()
});
const pageSchema = z.object({
  data: z.array(activitySchema),
  links: z.object({ next: z.string().min(1).nullable() }),
  meta: z.object({ current_page: z.number().int().positive() })
});
const eventSchema = z.object({
  domainId: selectionSchema.shape.domainId,
  activity: activitySchema
});
const families = {
  delivery: ['sent', 'delivered'],
  failure: ['hard_bounced', 'soft_bounced', 'deferred', 'suppressed'],
  engagement: ['opened', 'opened_unique', 'clicked', 'clicked_unique'],
  subscription: ['unsubscribed', 'spam_complaints']
} as const;
const supported = new Set<string>(Object.values(families).flat());
const eventId = (domainId: string, activityId: string) => `${domainId}:${activityId}`;

export let emailActivity = triggerGroup(spec, {
  key: 'activity',
  name: 'Email Activity',
  description: 'Read recent sending activity for one MailerSend domain.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { domainId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a MailerSend sending domain.'
      );
      let now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null) {
        return { events: [], updatedState: { domainId, from: now, to: null, page: 1 } };
      }
      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid MailerSend activity checkpoint.'
      );
      if (state.domainId !== domainId)
        throw createApiServiceError(
          'The MailerSend activity checkpoint belongs to a different domain.'
        );
      let to = state.to ?? Math.min(state.from + windowSeconds, now - visibilityLagSeconds);
      if (to <= state.from) return { events: [] };
      let client = new Client(ctx.auth);
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let seen = new Set<string>();
      let pageNumber = state.page;
      let reads = 0;
      let readPage = async (number: number) => {
        reads++;
        let page = parseWithServiceError(
          pageSchema,
          await client.listActivity(domainId, {
            // The local half-open interval assigns exact boundary timestamps to
            // only one window, even if the API includes both query endpoints.
            dateFrom: state.from - 1,
            dateTo: to,
            page: number,
            limit
          }),
          'Invalid MailerSend activity page.'
        );
        if (page.meta.current_page !== number)
          throw createApiServiceError('MailerSend returned a different activity page.');
        return page;
      };
      let atCapacity = (page: z.infer<typeof pageSchema>) =>
        page.links.next !== null || page.data.length >= limit;
      let pending = state.pendingEnds ?? [];
      for (; reads < 5; pageNumber++) {
        let page = await readPage(pageNumber);
        let hasNext = page.links.next !== null;
        if (
          (pageNumber === maxPage && atCapacity(page)) ||
          // MailerSend supports arbitrary pages. Check the cap before
          // dispatching a fresh window so splitting doesn't replay its pages.
          (pageNumber === 1 && hasNext && atCapacity(await readPage(maxPage)))
        ) {
          let midpoint = state.from + Math.floor((to - state.from) / 2);
          if (midpoint === state.from || pending.length === maxPendingWindows)
            throw createApiServiceError(
              'MailerSend activity exceeds the provider page limit for a one-second window.'
            );
          ctx.warn('mailersend_activity_window_split');
          return {
            events: [],
            updatedState: {
              domainId,
              from: state.from,
              to: midpoint,
              page: 1,
              pendingEnds: [to, ...pending]
            }
          };
        }
        for (let activity of page.data) {
          let timestamp = Date.parse(activity.created_at) / 1000;
          if (
            timestamp < state.from ||
            timestamp >= to ||
            !supported.has(activity.type) ||
            seen.has(activity.id)
          )
            continue;
          seen.add(activity.id);
          events.push({
            payload: { domainId, activity },
            idempotencyKey: eventId(domainId, activity.id)
          });
        }
        if (!hasNext) {
          let [nextEnd, ...remaining] = pending;
          return {
            events,
            updatedState: {
              domainId,
              from: to,
              to: nextEnd ?? null,
              page: 1,
              ...(remaining.length ? { pendingEnds: remaining } : {})
            }
          };
        }
      }
      return { events, updatedState: { ...state, to, page: pageNumber } };
    }
  })
  .routingMatchers(async ctx => [
    { credential: createHash('sha256').update(ctx.auth.token).digest('hex') }
  ])
  .build();

const outputSchema = z.object({
  activityId: z.string(),
  domainId: z.string(),
  event: z.string(),
  occurredAt: z.string(),
  emailId: z.string().nullable(),
  subject: z.string().nullable(),
  recipient: z.string().nullable(),
  suppressionReason: z.string().nullable()
});

export let emailActivityTriggers = (
  [
    ['delivery', 'email_delivery_activity', 'Email Delivery Activity'],
    ['failure', 'email_failure_activity', 'Email Failure Activity'],
    ['engagement', 'email_engagement_activity', 'Email Engagement Activity'],
    ['subscription', 'email_subscription_activity', 'Email Subscription Activity']
  ] as const
).map(([family, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(emailActivity)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['domainId', 'emailId', 'event'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return (
        parsed.success &&
        (families[family] as readonly string[]).includes(parsed.data.activity.type)
      );
    })
    .map(async ({ input: { domainId, activity } }) => ({
      type: `email.${activity.type}`,
      id: eventId(domainId, activity.id),
      output: {
        activityId: activity.id,
        domainId,
        event: activity.type,
        occurredAt: activity.created_at,
        emailId: activity.email?.id ?? null,
        subject: activity.email?.subject ?? null,
        recipient: activity.email?.recipient?.email ?? null,
        suppressionReason: activity.suppression_reason ?? null
      }
    }))
    .build()
);
