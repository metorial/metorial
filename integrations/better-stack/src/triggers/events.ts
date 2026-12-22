import { createHash } from 'node:crypto';
import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import {
  type Family,
  listTargets,
  OutgoingWebhookClient,
  receiverTokenParam,
  register,
  registrationSchema,
  unregister
} from './registration';

const resourceId = z.union([z.string().min(1), z.number().int().positive()]);
const rawResource = z.looseObject({
  id: resourceId,
  attributes: z.record(z.string(), z.unknown())
});
const resourceDelivery = z.looseObject({ event: z.string(), data: rawResource });
const incidentComment = z.object({ attributes: z.object({ content: z.string() }) });
const onCallDelivery = z.looseObject({
  data: z.looseObject({
    calendar_id: resourceId,
    change: z.string(),
    message: z.string(),
    emails: z.array(z.string()),
    on_holiday_emails: z.array(z.string())
  })
});
const families = {
  incident_change: ['started', 'acknowledged', 'resolved', 'reopened', 'comment'],
  on_call_change: ['on_call', 'holiday']
} as const;
const outputSchema = z.object({
  teamId: z.string(),
  resourceId: z.string(),
  change: z.string(),
  payload: z.record(z.string(), z.unknown())
});
const eventSchema = outputSchema.extend({ eventId: z.string().min(1) });

const makeGroup = (family: Family, key: string, name: string) =>
  triggerGroup(spec, { key, name, eventSchema })
    .webhook({
      autoRegistration: {
        webhookTargetList: async ctx => {
          if (ctx.auth.tokenType === 'telemetry') return { targets: [], nextPageToken: null };
          const result = await listTargets(
            new OutgoingWebhookClient(ctx.auth),
            ctx.input.pageToken
          );
          if (result.isPartial)
            ctx.warn({ message: 'Better Stack team discovery reached its page limit.' });
          return result;
        },
        webhookRegister: ctx =>
          register(new OutgoingWebhookClient(ctx.auth), family, ctx.input),
        webhookUnregister: async ctx => {
          await unregister(
            new OutgoingWebhookClient(ctx.auth),
            family,
            ctx.input.webhookRegistrationPayload
          );
        }
      },
      process: async ctx => {
        const skip = (reason: string, status: number, headers?: Record<string, string>) => {
          const code = `better_stack_webhook_${reason}`;
          ctx.warn({ message: code });
          return skipWebhook(code, { status, headers, body: '' });
        };
        const { request } = ctx.input;
        const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success || saved.data.family !== family)
          return skip('registration_invalid', 500);
        if (request.method !== 'POST')
          return skip('method_not_allowed', 405, { Allow: 'POST' });
        // The private receiver URL authenticates the hook while preserving the native
        // event envelope; Better Stack does not document a signature for this mode.
        const tokens = new URL(request.url).searchParams.getAll(receiverTokenParam);
        const [secret] = tokens;
        if (
          tokens.length !== 1 ||
          !secret ||
          !/^[a-f0-9]{64}$/.test(secret) ||
          !timingSafeStringEqual(saved.data.secret, secret)
        )
          return skip('secret_invalid', 401);
        let body: unknown;
        let bytes: ArrayBuffer;
        try {
          bytes = await request.arrayBuffer();
          body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        } catch {
          return skip('body_invalid', 400);
        }
        let resourceId: string;
        let change: string;
        let payload: Record<string, unknown>;
        if (family === 'on_call_change') {
          const parsed = onCallDelivery.safeParse(body);
          if (!parsed.success) return skip('envelope_invalid', 400);
          ({ change } = parsed.data.data);
          resourceId = String(parsed.data.data.calendar_id);
          payload = parsed.data;
        } else {
          const parsed = resourceDelivery.safeParse(body);
          if (!parsed.success) return skip('envelope_invalid', 400);
          change = parsed.data.event;
          if (
            family === 'incident_change' &&
            change === 'comment' &&
            !incidentComment.safeParse(parsed.data.comment).success
          )
            return skip('envelope_invalid', 400);
          resourceId = String(parsed.data.data.id);
          payload = parsed.data;
        }
        if (!(families[family] as readonly string[]).includes(change))
          return skip('event_unsupported', 200);
        const eventId = `${saved.data.hookId}:${createHash('sha256').update(new Uint8Array(bytes)).digest('hex')}`;
        return {
          events: [
            {
              payload: { teamId: saved.data.teamId, resourceId, change, eventId, payload },
              // Automatic groups route via target subscriptions.
              matchers: [],
              idempotencyKey: eventId
            }
          ],
          response: { status: 200, body: '' }
        };
      }
    })
    .routingMatchers(async () => []) // Automatic subscriptions supply the routing target.
    .build();

export const incidentEvents = makeGroup(
  'incident_change',
  'incident_events',
  'Incident Events'
);
export const onCallEvents = makeGroup('on_call_change', 'on_call_events', 'On-call Events');
export const triggerGroups = [incidentEvents, onCallEvents];

const trigger = (
  group: typeof incidentEvents,
  key: string,
  name: string,
  change: string,
  type: string
) =>
  SlateTrigger.create(spec, { key, name, description: `Runs when ${name.toLowerCase()}.` })
    .triggerGroup(group)
    .authMethods(['uptime_token', 'global_token'])
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['teamId', 'resourceId', 'change'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.change === change;
    })
    .map(async ({ input: { eventId: id, ...output } }) => ({ type, id, output }))
    .build();

export const triggers = [
  trigger(
    incidentEvents,
    'incident_started',
    'Incident Started',
    'started',
    'incident.started'
  ),
  trigger(
    incidentEvents,
    'incident_acknowledged',
    'Incident Acknowledged',
    'acknowledged',
    'incident.acknowledged'
  ),
  trigger(
    incidentEvents,
    'incident_resolved',
    'Incident Resolved',
    'resolved',
    'incident.resolved'
  ),
  trigger(
    incidentEvents,
    'incident_reopened',
    'Incident Reopened',
    'reopened',
    'incident.reopened'
  ),
  trigger(
    incidentEvents,
    'incident_commented',
    'Incident Commented',
    'comment',
    'incident.commented'
  ),
  trigger(
    onCallEvents,
    'on_call_changed',
    'On-call Contact Changed',
    'on_call',
    'on_call.changed'
  ),
  trigger(
    onCallEvents,
    'on_call_holiday_changed',
    'On-call Holiday Changed',
    'holiday',
    'on_call.holiday_changed'
  )
];
