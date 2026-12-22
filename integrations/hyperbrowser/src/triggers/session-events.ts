import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { HyperbrowserClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1);
const teamId = z.uuid();
const teamMatcher = (id: string) => ({ teamId: id.toLowerCase() });
const userConfig = z.object({
  teamId: teamId.describe('Your team ID from the teamId field returned by Get Session.'),
  signingSecret: z
    .string()
    .min(1)
    .describe('The secret from Hyperbrowser Settings → Webhooks.')
});
const session = z.looseObject({ sessionId: id });
const tab = session.extend({ targetId: id.nullable(), pageUrl: z.string().nullable() });
const captcha = tab.extend({ captcha: id, status: id, error: z.string().optional() });
const types = {
  'session.downloads.updated': [
    'Session Downloads Updated',
    session.extend({ path: id, updatedAt: z.number().int() })
  ],
  'session.tab.opened': ['Session Tab Opened', tab],
  'session.captcha.detected': ['Session CAPTCHA Detected', captcha],
  'session.captcha.solved': ['Session CAPTCHA Solved', captcha],
  'session.closed': ['Session Closed', session.extend({ status: id })],
  'session.video_recording.completed': ['Session Video Recording Completed', session],
  'session.video_recording.failed': ['Session Video Recording Failed', session]
} satisfies Record<string, [string, z.ZodType<{ sessionId: string }>]>;
const isSupported = (type: string): type is keyof typeof types => Object.hasOwn(types, type);
const envelope = z.looseObject({
  type: id,
  eventId: z.uuid(),
  timestamp: z.number().int(),
  data: z.record(z.string(), z.unknown())
});
const eventSchema = envelope.extend({ teamId });
const output = eventSchema.extend({ sessionId: id });
const sessionIdentity = z.object({ id, teamId });

export const sessionEvents = triggerGroup(spec, {
  key: 'session_events',
  name: 'Session Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: userConfig,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. Get access to Hyperbrowser’s webhook beta. Use a connection key with browser session read access and create at least one session in the team.',
          '2. Use Get Session for a session in that team and copy its `teamId`. In Hyperbrowser Settings → Webhooks, generate and copy your team’s signing secret.',
          '3. Submit the team ID and signing secret here before saving or testing the URL. The endpoint rejects deliveries until setup is complete.',
          `4. In Hyperbrowser Settings → Webhooks, enable webhooks, enter \`${ctx.input.webhookUrl}\`, select the desired events, and save. Only newly created sessions inherit the settings.`
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          userConfig,
          ctx.input.userWebhookRegistrationPayload,
          'Enter a Hyperbrowser team ID and webhook signing secret.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`hyperbrowser_webhook_${reason}`);
        return skipWebhook(`hyperbrowser_webhook_${reason}`, { status, headers, body: '' });
      };
      const saved = userConfig.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const timestamp = request.headers.get('X-Webhook-Timestamp') ?? '';
      const signature = request.headers.get('X-Webhook-Signature') ?? '';
      if (!/^\d{1,15}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(signature)) {
        return skip('signature_invalid', 401);
      }
      if (Math.abs(Date.now() - Number(timestamp)) > 300_000) {
        return skip('signature_stale', 401);
      }
      let payload: unknown;
      try {
        const raw = Buffer.from(await request.arrayBuffer());
        if (
          !verifyHmacSignature({
            secret: saved.data.signingSecret,
            payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
            signature: signature.toLowerCase(),
            digest: 'hex'
          })
        )
          return skip('signature_invalid', 401);
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const parsed = envelope.safeParse(payload);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const event = parsed.data;
      if (
        event.type !== request.headers.get('X-Webhook-Event-Type') ||
        event.eventId !== request.headers.get('X-Webhook-Event-Id')
      )
        return skip('identity_mismatch', 403);
      if (!isSupported(event.type)) return skip('event_unsupported', 200);
      if (!types[event.type][1].safeParse(event.data).success)
        return skip('event_invalid', 400);
      const matcher = teamMatcher(saved.data.teamId);
      return {
        events: [
          {
            payload: { ...event, ...matcher },
            matchers: [matcher],
            idempotencyKey: event.eventId
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const result = await new HyperbrowserClient(ctx.auth).listSessions();
    const { sessions } = parseWithServiceError(
      z.object({ sessions: z.array(sessionIdentity) }),
      result,
      'Hyperbrowser returned an invalid session list.'
    );
    const teams = new Set(sessions.map(session => teamMatcher(session.teamId).teamId));
    if (teams.size !== 1) {
      throw createApiServiceError(
        'Use a Hyperbrowser API key with session read access for one team with at least one visible browser session.'
      );
    }
    return [...teams].map(teamMatcher);
  })
  .build();

export const sessionTriggers = Object.entries(types).map(([type, [name, data]]) => {
  const input = eventSchema.extend({ type: z.literal(type), data });
  return SlateTrigger.create(spec, { key: type.replaceAll('.', '_'), name })
    .triggerGroup(sessionEvents)
    .input(input)
    .output(output)
    .eventAttributes(['teamId', 'sessionId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ctx => {
      const event = ctx.input;
      const sessionId = event.data.sessionId;
      // The signed envelope has no team ID. Resolve the session with the
      // recipient's key to prevent a mistaken secret/team pairing from leaking events.
      const session = parseWithServiceError(
        sessionIdentity,
        await new HyperbrowserClient(ctx.auth).getSession(sessionId),
        'Hyperbrowser returned an invalid session identity.'
      );
      if (
        session.id !== sessionId ||
        teamMatcher(session.teamId).teamId !== teamMatcher(event.teamId).teamId
      )
        throw createApiServiceError('The Hyperbrowser event does not belong to this team.');
      return { type, id: event.eventId, output: { ...event, sessionId } };
    })
    .build();
});
