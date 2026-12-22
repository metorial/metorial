import { createHash } from 'node:crypto';
import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { isResendReceivedRangeExpired } from '../lib/errors';
import { spec } from '../spec';

const delayMs = 120_000;
const pageSize = 100;
const pageBudget = 5;
const time = z.iso.datetime({ offset: true });
const received = z.object({
  id: z.uuid(),
  from: z.string().min(1),
  to: z.array(z.string()),
  subject: z.string(),
  created_at: time,
  message_id: z.string().nullish()
});
const pageSchema = z.object({
  object: z.literal('list'),
  has_more: z.boolean(),
  data: z.array(received).max(pageSize)
});
const stateSchema = z.object({
  through: time,
  pending: z.object({ end: time, after: z.uuid() }).optional()
});
const output = z.object({
  emailId: z.uuid(),
  from: z.string(),
  to: z.array(z.string()),
  subject: z.string(),
  receivedAt: time,
  messageId: z.string().nullable()
});
const key = (id: string) => `resend:received:${id}`;
// Some Resend list endpoints document `2026-04-03 22:13:42.674981+00` timestamps.
const isoTimestamps = (response: unknown) => {
  const page = z
    .looseObject({ data: z.array(z.looseObject({ created_at: z.string() })) })
    .safeParse(response);
  if (!page.success) return response;
  return {
    ...page.data,
    data: page.data.data.map(email => ({
      ...email,
      created_at: email.created_at.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')
    }))
  };
};

// https://resend.com/docs/api-reference/emails/list-received-emails
// https://resend.com/docs/api-reference/pagination
export const receivedEmailEvents = triggerGroup(spec, {
  key: 'received_email_events',
  name: 'Received Emails',
  eventSchema: received
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      const client = new Client(ctx.auth);
      if (ctx.input.state === null) {
        await client.listReceivedEmails({ limit: 1 });
        return { events: [], updatedState: { through: new Date(now).toISOString() } };
      }
      const state = stateSchema.safeParse(ctx.input.state);
      if (!state.success)
        throw createApiServiceError('Invalid Resend received email checkpoint.');
      const currentEnd = now - delayMs;
      let start = Date.parse(state.data.through);
      let end = state.data.pending ? Date.parse(state.data.pending.end) : currentEnd;
      if (start >= end) {
        if (state.data.pending)
          throw createApiServiceError('Invalid Resend received email window.');
        return { events: [] };
      }
      let after = state.data.pending?.after;
      const seen = new Set(after ? [after] : []);
      const events: { payload: z.infer<typeof received>; idempotencyKey: string }[] = [];
      for (let pageIndex = 0; pageIndex < pageBudget; pageIndex++) {
        const endDate = new Date(end).toISOString();
        const startDate = new Date(start).toISOString();
        let response: unknown;
        try {
          response = await client.listReceivedEmails({
            limit: pageSize,
            after,
            start_date: startDate,
            end_date: endDate
          });
        } catch (error) {
          if (
            pageIndex !== 0 ||
            !state.data.pending ||
            end >= currentEnd ||
            !isResendReceivedRangeExpired(error)
          ) {
            throw error;
          }
          // A documented retention error proves the old end is no longer
          // readable. Resend clamps this new, overlapping range to retention.
          ctx.warn('resend_received_email_range_expired');
          start = end;
          end = currentEnd;
          after = undefined;
          seen.clear();
          continue;
        }
        const page = pageSchema.safeParse(isoTimestamps(response));
        if (!page.success)
          throw createApiServiceError('Resend returned an invalid received email page.');
        for (const payload of page.data.data) {
          const date = Date.parse(payload.created_at);
          if (seen.has(payload.id) || date < start || date > end) {
            throw createApiServiceError(
              'Resend returned a repeated email or an email outside the requested window.'
            );
          }
          seen.add(payload.id);
          // The API includes both endpoints. Defer the exact upper boundary to
          // the next window rather than adding 1ms and risking a precision gap.
          if (date < end) events.push({ payload, idempotencyKey: key(payload.id) });
        }
        if (!page.data.has_more) return { events, updatedState: { through: endDate } };
        after = page.data.data.at(-1)?.id;
        if (!after)
          throw createApiServiceError(
            'Resend indicated more results without a continuation cursor.'
          );
      }
      return {
        events,
        updatedState: {
          through: new Date(start).toISOString(),
          pending: { end: new Date(end).toISOString(), after }
        }
      };
    }
  })
  // Poll progress is scoped to the callback instance, not shared across connections.
  .routingMatchers(async ctx => [
    { credential: createHash('sha256').update(ctx.auth.token).digest('hex') }
  ])
  .build();

export const emailReceived = SlateTrigger.create(spec, {
  key: 'email_received',
  name: 'Email Received'
})
  .triggerGroup(receivedEmailEvents)
  .input(received)
  .output(output)
  .eventAttributes(['emailId', 'from', 'to'])
  .matches(payload => received.safeParse(payload).success)
  .map(async ctx => ({
    type: 'email.received',
    id: key(ctx.input.id),
    output: {
      emailId: ctx.input.id,
      from: ctx.input.from,
      to: ctx.input.to,
      subject: ctx.input.subject,
      receivedAt: ctx.input.created_at,
      messageId: ctx.input.message_id ?? null
    }
  }))
  .build();
