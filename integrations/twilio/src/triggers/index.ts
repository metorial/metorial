import { rememberPageToken, SlateTrigger, triggerGroup } from '@slates/provider';
import { z } from 'zod';
import { TwilioClient } from '../lib/client';
import { twilioServiceError } from '../lib/errors';
import { spec } from '../spec';

const accountSidSchema = z.string().regex(/^AC[a-fA-F0-9]{32}$/);
const messageSidSchema = z.string().regex(/^(?:SM|MM)[a-fA-F0-9]{32}$/);
const timestampSchema = z.iso.datetime();
const eventSchema = z.object({
  accountSid: accountSidSchema,
  messageSid: messageSidSchema,
  status: z.literal('received'),
  from: z.string().nullable(),
  to: z.string().nullable(),
  body: z.string().nullable(),
  numMedia: z.number().int().nonnegative().nullable(),
  messagingServiceSid: z.string().nullable(),
  receivedAt: timestampSchema
});
const rowSchema = z.object({
  account_sid: accountSidSchema,
  sid: messageSidSchema,
  status: z.string(),
  direction: z.string(),
  date_sent: z.string().nullish(),
  from: z.string().nullish(),
  to: z.string().nullish(),
  body: z.string().nullish(),
  num_media: z
    .string()
    .regex(/^\d{1,5}$/)
    .nullish(),
  messaging_service_sid: z.string().nullish()
});
const pageSize = 1000;
const pageLimit = 50;
const pageSchema = z.object({
  messages: z.array(rowSchema).max(pageSize),
  next_page_uri: z.string().max(4096).nullable()
});
const stateSchema = z.object({
  accountSid: accountSidSchema,
  startedAt: timestampSchema.optional(),
  through: timestampSchema
});

const minute = 60_000;
const lookback = 30 * minute;
const visibilityDelay = 5 * minute;
const historyLimit = 24 * 60 * minute;
const apiOrigin = 'https://api.twilio.com';

const accountIdentity = (accountSid: string) => {
  let parsed = accountSidSchema.safeParse(accountSid);
  if (!parsed.success)
    throw twilioServiceError('A valid Twilio Account SID is required to watch messages.');
  return { accountSid: parsed.data };
};

const nextToken = (uri: string, accountSid: string) => {
  let url = z.url().safeParse(uri.startsWith('/') ? `${apiOrigin}${uri}` : uri);
  if (!url.success) throw twilioServiceError('Twilio returned an invalid Messages page URL.');
  let next = new URL(url.data);
  let tokens = next.searchParams.getAll('PageToken');
  if (
    next.origin !== apiOrigin ||
    next.username ||
    next.password ||
    next.pathname !== `/2010-04-01/Accounts/${accountSid}/Messages.json` ||
    tokens.length !== 1 ||
    !/^[!-~]{1,512}$/.test(tokens[0] ?? '')
  ) {
    throw twilioServiceError('Twilio returned an invalid Messages page cursor.');
  }
  // Reuse only the cursor; credentials always go to the URLs built by TwilioClient.
  let page = url.data.match(/[?&]Page=(\d{1,6})(?:&|$)/)?.[1];
  return { pageToken: tokens[0]!, page: page === undefined ? undefined : Number(page) };
};

export let inboundMessages = triggerGroup(spec, {
  key: 'inbound_messages',
  name: 'Inbound Messages',
  description: 'Watch completed inbound messages recorded in your Twilio account.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let identity = accountIdentity(ctx.config.accountSid);
      let state = stateSchema.safeParse(ctx.input.state);
      if (
        ctx.input.state != null &&
        (!state.success || state.data.accountSid !== identity.accountSid)
      )
        throw twilioServiceError(
          'The saved Messages checkpoint does not match the Twilio account.'
        );

      let now = Date.now();
      let through = Math.floor((now - visibilityDelay) / 1000) * 1000;
      // The first check only records the start time.
      if (!state.success) {
        let startedAt = new Date(now).toISOString();
        return {
          events: [],
          updatedState: { ...identity, startedAt, through: new Date(through).toISOString() }
        };
      }
      let { startedAt } = state.data;
      let previous = Date.parse(state.data.through);
      if (previous >= through) return { events: [] };
      let lower = Math.max(
        previous - lookback,
        through - historyLimit,
        startedAt ? Date.parse(startedAt) : 0
      );
      if (previous - lookback < through - historyLimit)
        ctx.warn('twilio_messages_poll_history_limit');

      let client = new TwilioClient({ ...ctx.auth, ...identity });
      let messages = new Map<string, z.infer<typeof eventSchema>>();
      let seenTokens = new Set<string>();
      let pageToken: string | undefined;
      let pageNumber: number | undefined;
      let finished = false;
      for (let page = 0; page < pageLimit; page++) {
        let response = pageSchema.safeParse(
          await client.listMessages({
            dateSentAfter: new Date(lower).toISOString().slice(0, 10),
            pageSize,
            pageToken,
            page: pageNumber
          })
        );
        if (!response.success)
          throw twilioServiceError('Twilio returned an invalid Messages page.');
        let passedWindow = false;
        for (let row of response.data.messages) {
          if (row.account_sid !== identity.accountSid)
            throw twilioServiceError('Twilio returned a message from a different account.');
          if (!row.date_sent) continue;
          let timestamp = Date.parse(row.date_sent);
          if (!Number.isFinite(timestamp))
            throw twilioServiceError('Twilio returned an invalid message timestamp.');
          // Messages lists are sorted by DateSent in descending order, so no later page is needed.
          if (timestamp < lower) passedWindow = true;
          if (
            timestamp < lower ||
            timestamp > through ||
            row.direction !== 'inbound' ||
            row.status !== 'received'
          )
            continue;
          messages.set(row.sid, {
            ...identity,
            messageSid: row.sid,
            status: 'received',
            from: row.from ?? null,
            to: row.to ?? null,
            body: row.body ?? null,
            numMedia: row.num_media == null ? null : Number(row.num_media),
            messagingServiceSid: row.messaging_service_sid ?? null,
            receivedAt: new Date(timestamp).toISOString()
          });
        }
        if (passedWindow || !response.data.next_page_uri) {
          finished = true;
          break;
        }
        ({ pageToken, page: pageNumber } = nextToken(
          response.data.next_page_uri,
          identity.accountSid
        ));
        if (!rememberPageToken(seenTokens, pageToken))
          throw twilioServiceError('Twilio repeated a Messages page cursor.');
      }
      if (!finished) {
        ctx.warn('twilio_messages_poll_page_limit');
        throw twilioServiceError(
          'The Twilio message window exceeded the poll limit; the checkpoint was not advanced.'
        );
      }
      return {
        events: [...messages.values()].reverse().map(payload => ({
          payload,
          idempotencyKey: payload.messageSid
        })),
        updatedState: { ...identity, startedAt, through: new Date(through).toISOString() }
      };
    }
  })
  .routingMatchers(async ctx => [accountIdentity(ctx.config.accountSid)])
  .build();

export let matchesInboundMessage = (payload: unknown) =>
  eventSchema.safeParse(payload).success;

export let messageReceived = SlateTrigger.create(spec, {
  key: 'message_received',
  name: 'Message Received',
  description: 'A new inbound message is available in your Twilio message history.'
})
  .triggerGroup(inboundMessages)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['accountSid', 'messageSid', 'messagingServiceSid', 'status'])
  .matches(matchesInboundMessage)
  .map(async ctx => {
    if (ctx.input.accountSid !== ctx.config.accountSid)
      throw twilioServiceError('The Twilio message belongs to a different account.');
    return { type: 'message.received', id: ctx.input.messageSid, output: ctx.input };
  })
  .build();
