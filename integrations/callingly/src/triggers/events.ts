import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const types = ['lead.created', 'lead.updated', 'call.completed', 'sms.received'] as const;
const id = z.string().min(1);
const me = z.object({
  data: z.object({
    user: z.object({ id }),
    account: z.object({ id, name: z.string().nullish() })
  })
});
const target = z.object({ accountId: id, userId: id });
const registration = target.extend({ subscriptionId: id, secret: id });
const created = z.object({ data: z.object({ id, secret: id }) });
const page = z.object({
  data: z.array(z.object({ id })),
  next_cursor: z.string().nullish()
});
const eventSchema = z.object({
  id,
  type: z.enum(types),
  created_at: z.string(),
  data: z.record(z.string(), z.unknown())
});

const identifier = (value: z.infer<typeof target>) =>
  `callingly:account:${value.accountId}:user:${value.userId}`;
const identify = async (client: Client) => {
  const { data } = parseWithServiceError(
    me,
    await client.getMe(),
    'Callingly returned no valid account identity.'
  );
  return { accountId: data.account.id, userId: data.user.id, name: data.account.name };
};

export const callinglyEvents = triggerGroup(spec, {
  key: 'account_events',
  name: 'Account Events',
  description: 'Lead, call and text message activity in Callingly.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Callingly page token.');
        if (ctx.config.accountId) {
          ctx.warn('callingly_webhook_client_account_unsupported');
          return { targets: [], nextPageToken: null, isPartial: true };
        }
        const current = await identify(new Client(ctx.auth));
        const payload = { accountId: current.accountId, userId: current.userId };
        return {
          targets: [
            {
              name: current.name || 'Callingly account',
              webhookTargetIdentifier: identifier(payload),
              webhookTargetPayload: payload,
              metadata: payload,
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const requested = target.safeParse(ctx.input.webhookTargetPayload);
        if (
          !requested.success ||
          identifier(requested.data) !== ctx.input.webhookTargetIdentifier ||
          !ctx.input.webhookUrl.startsWith('https://')
        )
          throw createApiServiceError('Invalid Callingly webhook target or URL.');
        const client = new Client(ctx.auth);
        const current = await identify(client);
        if (identifier(current) !== identifier(requested.data))
          throw createApiServiceError('The Callingly account changed.');
        const { data } = parseWithServiceError(
          created,
          await client.createSubscription({ url: ctx.input.webhookUrl, events: types }),
          'Callingly did not return a valid webhook subscription.'
        );
        return {
          webhookRegistrationIdentifier: data.id,
          webhookRegistrationPayload: {
            ...requested.data,
            subscriptionId: data.id,
            secret: data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Callingly webhook registration.'
        );
        const client = new Client(ctx.auth);
        if (identifier(await identify(client)) !== identifier(saved))
          throw createApiServiceError('The Callingly account changed.');
        try {
          await client.deleteSubscription(saved.subscriptionId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          let cursor: string | undefined;
          for (let index = 0; index < 5; index++) {
            const listed = page.safeParse(
              await client.listSubscriptions({ cursor, limit: 200 })
            );
            if (!listed.success || listed.data.data.some(h => h.id === saved.subscriptionId))
              throw error;
            if (!listed.data.next_cursor) return;
            cursor = listed.data.next_cursor;
          }
          throw error;
        }
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number) => {
        ctx.warn(`callingly_webhook_${reason}`);
        return skipWebhook(`callingly_webhook_${reason}`, { status, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const header = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(
        request.headers.get('x-signature') ?? ''
      );
      if (!header) return skip('signature_invalid', 401);
      const [, timestamp, signature = ''] = header;
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
        return skip('signature_stale', 401);
      const body = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${timestamp}.`), body]);
      if (
        !verifyHmacSignature({ secret: saved.data.secret, payload, signature, digest: 'hex' })
      )
        return skip('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(body.toString('utf8'));
      } catch {
        return skip('body_invalid', 400);
      }
      const event = eventSchema.safeParse(raw);
      if (!event.success) return skip('event_unsupported', 200);
      // Automatic groups route through the target subscription, not matchers.
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: event.data.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

const text = z.string().nullable();
const leadOutput = z.object({
  leadId: z.string(),
  teamId: text,
  firstName: text,
  lastName: text,
  phone: text,
  email: text,
  source: text,
  company: text,
  stage: text,
  tags: z.array(z.string())
});
const record = (value: unknown) =>
  (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
const string = (value: unknown) => (typeof value === 'string' ? value : null);
const lead = (value: unknown) => {
  const data = record(value);
  return {
    leadId: string(data.id) ?? '',
    teamId: string(data.team_id),
    firstName: string(data.first_name),
    lastName: string(data.last_name),
    phone: string(data.phone),
    email: string(data.email),
    source: string(data.source),
    company: string(data.company),
    stage: string(data.stage),
    tags: Array.isArray(data.tags) ? data.tags.filter(tag => typeof tag === 'string') : []
  };
};
const matches = (type: (typeof types)[number]) => (value: unknown) => {
  const parsed = eventSchema.safeParse(value);
  return (
    parsed.success && parsed.data.type === type && typeof parsed.data.data.id === 'string'
  );
};

export const leadCreated = SlateTrigger.create(spec, {
  key: 'lead_created',
  name: 'Lead Created',
  description: 'A lead was added from any source.'
})
  .triggerGroup(callinglyEvents)
  .input(eventSchema)
  .output(leadOutput)
  .eventAttributes(['leadId', 'teamId'])
  .matches(matches('lead.created'))
  .map(async ({ input }) => ({ id: input.id, type: input.type, output: lead(input.data) }))
  .build();

export const leadUpdated = SlateTrigger.create(spec, {
  key: 'lead_updated',
  name: 'Lead Updated',
  description: 'Contact details, stage, owner, tags or a custom field of a lead changed.'
})
  .triggerGroup(callinglyEvents)
  .input(eventSchema)
  .output(leadOutput.extend({ changedFields: z.array(z.string()) }))
  .eventAttributes(['leadId', 'teamId', 'stage'])
  .matches(matches('lead.updated'))
  .map(async ({ input }) => ({
    id: input.id,
    type: input.type,
    output: {
      ...lead(input.data),
      changedFields: Array.isArray(input.data.changes)
        ? input.data.changes.flatMap(change => string(record(change).field) ?? [])
        : []
    }
  }))
  .build();

export const callCompleted = SlateTrigger.create(spec, {
  key: 'call_completed',
  name: 'Call Completed',
  description: 'An AI call ended and its summary and recording are final.'
})
  .triggerGroup(callinglyEvents)
  .input(eventSchema)
  .output(
    z.object({
      callId: z.string(),
      direction: text,
      outcome: text,
      answered: z.boolean().nullable(),
      durationSeconds: z.number().nullable(),
      summary: text,
      recordingUrl: text,
      lead: leadOutput
    })
  )
  .eventAttributes(['callId', 'direction', 'outcome'])
  .matches(matches('call.completed'))
  .map(async ({ input: { id, type, data } }) => ({
    id,
    type,
    output: {
      callId: string(data.id) ?? '',
      direction: string(data.direction),
      outcome: string(data.outcome),
      answered: typeof data.answered === 'boolean' ? data.answered : null,
      durationSeconds:
        typeof data.duration_seconds === 'number' ? data.duration_seconds : null,
      summary: string(data.summary),
      recordingUrl: string(data.recording_url),
      lead: lead(data.lead)
    }
  }))
  .build();

export const smsReceived = SlateTrigger.create(spec, {
  key: 'sms_received',
  name: 'Text Message Received',
  description: 'A lead sent a text message.'
})
  .triggerGroup(callinglyEvents)
  .input(eventSchema)
  .output(z.object({ messageId: z.string(), body: text, lead: leadOutput }))
  .eventAttributes(['messageId'])
  .matches(matches('sms.received'))
  .map(async ({ input: { id, type, data } }) => ({
    id,
    type,
    output: {
      messageId: string(data.id) ?? '',
      body: string(data.body),
      lead: lead(data.lead)
    }
  }))
  .build();
