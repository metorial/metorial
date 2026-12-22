import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { MailgunClient } from '../lib/client';
import { mailgunServiceError } from '../lib/errors';
import { spec } from '../spec';

const domainName = z
  .string()
  .max(253)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i)
  .transform(value => value.toLowerCase());
const selectionSchema = z.object({
  domainName: domainName.describe(
    'Sending domain to watch. Use List Domains to find authorized domains.'
  )
});
const id = z.string().min(1).max(256);
const region = z.enum(['us', 'eu']);
const millis = z.number().int().nonnegative().max(8_640_000_000_000_000);
const cursor = z.string().min(1).max(4096);
const windowMs = 15 * 60 * 1000;
const lagMs = 2 * windowMs;
const maxAgeMs = 30 * 24 * 60 * 60 * 1000;
const pageSize = 100;
const pageBudget = 10;
const event = z.enum(['delivered', 'failed']);
const stateSchema = z.object({
  region,
  name: domainName,
  domainId: id,
  from: millis,
  continuation: z
    .object({
      end: millis,
      token: cursor,
      lastTimestamp: millis,
      recentTokens: z.array(cursor).max(16)
    })
    .optional()
});
const log = z.object({
  id,
  event,
  '@timestamp': z.iso.datetime({ offset: true }),
  domain: z.object({ name: domainName }),
  recipient: z.string().optional(),
  severity: z.string().optional(),
  reason: z.string().optional(),
  message: z
    .object({ headers: z.object({ 'message-id': z.string().optional() }).optional() })
    .optional()
});
const logPage = z.object({
  start: z.string(),
  end: z.string(),
  items: z.array(log).max(pageSize),
  pagination: z.object({ next: z.string().max(4096).nullish() })
});
const output = z.object({
  eventId: id,
  event,
  domainName,
  domainId: id,
  region,
  occurredAt: z.iso.datetime({ offset: true }),
  recipient: z.string().optional(),
  messageId: z.string().optional(),
  severity: log.shape.severity,
  reason: z.string().optional()
});
const eventKey = (payload: z.infer<typeof output>) =>
  JSON.stringify([
    payload.region,
    payload.domainId,
    new Date(payload.occurredAt).toISOString().slice(0, 10),
    payload.eventId
  ]);
const rfc2822 = (time: number) => new Date(time).toUTCString().replace(/ GMT$/, ' +0000');

export const deliveryLogs = triggerGroup(spec, {
  key: 'delivery_logs',
  name: 'Mailgun Delivery Logs',
  eventSchema: output,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { domainName: name } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a Mailgun sending domain.'
      );
      const region = ctx.config.region;
      const client = new MailgunClient({ token: ctx.auth.token, region });
      const { domain } = parseWithServiceError(
        z.object({ domain: z.object({ id, name: domainName }) }),
        await client.getDomain(name),
        'Mailgun did not return the selected domain identity.'
      );
      if (domain.name !== name)
        throw mailgunServiceError('The Mailgun domain does not match the selection.');
      const now = Math.floor(Date.now() / 1000) * 1000;
      if (ctx.input.state == null) {
        return { events: [], updatedState: { region, name, domainId: domain.id, from: now } };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Mailgun delivery checkpoint.'
      );
      if (state.region !== region || state.name !== name || state.domainId !== domain.id) {
        throw mailgunServiceError(
          'The Mailgun checkpoint belongs to a different region or domain.'
        );
      }
      if (now - state.from > maxAgeMs) {
        throw mailgunServiceError(
          'The Mailgun checkpoint is older than log retention. Recreate the callback to resume with new events.'
        );
      }
      const { continuation } = state;
      let from = state.from;
      let end = continuation?.end ?? from + windowMs;
      if (end !== from + windowMs)
        throw mailgunServiceError('Invalid Mailgun delivery window.');
      const cutoff = now - lagMs;
      if (end > cutoff) return { events: [] };
      let token = continuation?.token;
      let lastTimestamp = continuation?.lastTimestamp ?? from - 1000;
      const cursors = new Set(continuation?.recentTokens ?? []);
      const emitted = new Map<string, z.infer<typeof output>>();
      for (let i = 0; i < pageBudget && end <= cutoff; i++) {
        const queryStart = from - 1000;
        const page = parseWithServiceError(
          logPage,
          await client.queryLogs({
            // A one-second overlap makes boundary handling independent of inclusive filters.
            start: rfc2822(queryStart),
            end: rfc2822(end),
            events: ['delivered', 'failed'],
            filters: [
              { attribute: 'domain', comparator: '=', values: [{ label: name, value: name }] }
            ],
            includeSubaccounts: false,
            pagination: { sort: 'timestamp:asc', token, limit: pageSize }
          }),
          'Mailgun returned an invalid log page.'
        );
        if (Date.parse(page.start) !== queryStart || Date.parse(page.end) !== end) {
          throw mailgunServiceError('Mailgun returned logs for a different date window.');
        }
        for (const log of page.items) {
          const timestamp = Date.parse(log['@timestamp']);
          if (log.domain.name !== name || timestamp < lastTimestamp || timestamp > end) {
            throw mailgunServiceError(
              'Mailgun returned a mismatched domain or an out-of-order log page.'
            );
          }
          lastTimestamp = timestamp;
          if (timestamp < from || timestamp >= end) continue;
          const payload = {
            eventId: log.id,
            event: log.event,
            domainName: name,
            domainId: domain.id,
            region,
            occurredAt: log['@timestamp'],
            recipient: log.recipient,
            messageId: log.message?.headers?.['message-id'],
            severity: log.severity,
            reason: log.reason
          };
          emitted.set(eventKey(payload), payload);
        }
        token = page.items.length ? page.pagination.next || undefined : undefined;
        if (!token) {
          from = end;
          end += windowMs;
          lastTimestamp = from - 1000;
          cursors.clear();
          continue;
        }
        if (cursors.has(token))
          throw mailgunServiceError('Mailgun repeated a log page cursor.');
        cursors.add(token);
      }
      return {
        events: [...emitted].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: {
          region,
          name,
          domainId: domain.id,
          from,
          ...(token
            ? {
                continuation: {
                  end,
                  token,
                  lastTimestamp,
                  recentTokens: [...cursors].slice(-16)
                }
              }
            : {})
        }
      };
    }
  })
  // Poll events are scoped by the authorized domain and dispatched to their own instance.
  .routingMatchers(async ctx => [{ region: ctx.config.region }])
  .build();

export const deliveryTriggers = [
  { event: 'delivered', key: 'message_delivered', name: 'Mailgun Message Delivered' },
  { event: 'failed', key: 'message_failed', name: 'Mailgun Delivery Failed' }
].map(({ event, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(deliveryLogs)
    .input(output)
    .output(output)
    .eventAttributes(['domainId', 'messageId', 'severity'])
    .matches(payload => {
      const parsed = output.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ({ input }) => ({
      type: `message.${event}`,
      id: eventKey(input),
      output: input
    }))
    .build()
);
