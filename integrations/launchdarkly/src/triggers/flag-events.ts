import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { LAUNCHDARKLY_API_BASE_URLS, LaunchDarklyClient } from '../lib/client';
import { launchDarklyServiceError } from '../lib/errors';
import { spec } from '../spec';

const resources = 'proj/*:env/*:flag/*';
const statements = [{ effect: 'allow' as const, actions: ['*'], resources: [resources] }];
const target = z.object({ accountId: z.string().min(1) });
const registration = target.extend({
  baseUrl: z.string(),
  webhookId: z.string().min(1),
  secret: z.string().min(1)
});
const event = z.object({
  _id: z.string().min(1),
  date: z.number(),
  kind: z.string(),
  name: z.string().nullish(),
  title: z.string().nullish(),
  titleVerb: z.string().nullish(),
  description: z.string().nullish(),
  comment: z.string().nullish(),
  member: z.object({ email: z.string().nullish() }).nullish(),
  accesses: z
    .array(z.object({ action: z.string().nullish(), resource: z.string().nullish() }))
    .nullish()
});
const output = z.object({
  auditLogEntryId: z.string(),
  occurredAt: z.number(),
  flagKey: z.string().nullable(),
  projectKey: z.string().nullable(),
  environmentKey: z.string().nullable(),
  flagName: z.string().nullable(),
  actions: z.array(z.string()),
  title: z.string().nullable(),
  comment: z.string().nullable(),
  memberEmail: z.string().nullable()
});

const identity = async (auth: { token: string; baseUrl?: string }) => {
  const baseUrl = auth.baseUrl ?? LAUNCHDARKLY_API_BASE_URLS.commercial;
  const client = new LaunchDarklyClient(auth.token, baseUrl);
  const parsed = target.safeParse(await client.getCallerIdentity());
  if (!parsed.success)
    throw launchDarklyServiceError(
      'LaunchDarkly returned no account identity.',
      'invalid_provider_response'
    );
  return { client, baseUrl, accountId: parsed.data.accountId };
};
const identifier = (baseUrl: string, accountId: string) =>
  `launchdarkly:${new URL(baseUrl).host}:${accountId}`;

export const flagEvents = triggerGroup(spec, {
  key: 'flag_events',
  name: 'Feature Flag Events',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw launchDarklyServiceError('Unexpected page token.', 'invalid_page_token');
        const { baseUrl, accountId } = await identity(ctx.auth);
        return {
          targets: [
            {
              name: 'LaunchDarkly account',
              webhookTargetIdentifier: identifier(baseUrl, accountId),
              webhookTargetPayload: { accountId },
              metadata: { accountId },
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const requested = target.safeParse(ctx.input.webhookTargetPayload);
        const { client, baseUrl, accountId } = await identity(ctx.auth);
        if (
          !requested.success ||
          requested.data.accountId !== accountId ||
          ctx.input.webhookTargetIdentifier !== identifier(baseUrl, accountId) ||
          !ctx.input.webhookUrl.startsWith('https://')
        )
          throw launchDarklyServiceError(
            'Invalid LaunchDarkly target or webhook URL.',
            'invalid_webhook_target'
          );
        const secret = randomBytes(32).toString('hex');
        const raw = await client.createWebhook({
          name: 'Feature flag changes',
          url: ctx.input.webhookUrl,
          sign: true,
          secret,
          on: true,
          statements
        });
        const created = z
          .object({ _id: z.string().min(1), url: z.string(), on: z.boolean() })
          .safeParse(raw);
        if (
          !created.success ||
          created.data.url !== ctx.input.webhookUrl ||
          !created.data.on
        ) {
          if (created.success) await client.deleteWebhook(created.data._id);
          throw launchDarklyServiceError(
            'LaunchDarkly did not create the requested webhook.',
            'invalid_provider_response'
          );
        }
        return {
          webhookRegistrationIdentifier: created.data._id,
          webhookRegistrationPayload: {
            accountId,
            baseUrl,
            webhookId: created.data._id,
            secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw launchDarklyServiceError(
            'Invalid saved webhook registration.',
            'invalid_webhook_registration'
          );
        const { client, baseUrl, accountId } = await identity(ctx.auth);
        if (accountId !== saved.data.accountId || baseUrl !== saved.data.baseUrl)
          throw launchDarklyServiceError(
            'The connection belongs to a different LaunchDarkly account.',
            'account_mismatch'
          );
        try {
          await client.deleteWebhook(saved.data.webhookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
        }
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`launchdarkly_webhook_${reason}`, { status, body: '' });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const raw = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          signature: request.headers.get('x-ld-signature') ?? '',
          payload: raw,
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = event.safeParse(body);
      if (!parsed.success) return reject('body_invalid', 400);
      if (parsed.data.kind !== 'flag') return reject('event_unsupported', 200);
      return {
        // Automatic webhooks route by target subscription.
        events: [{ payload: parsed.data, idempotencyKey: parsed.data._id, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const featureFlagChanged = SlateTrigger.create(spec, {
  key: 'feature_flag_changed',
  name: 'Feature Flag Changed',
  description: 'A feature flag was created, toggled, retargeted, archived, or deleted.'
})
  .triggerGroup(flagEvents)
  .input(event)
  .output(output)
  .eventAttributes(['flagKey', 'projectKey', 'environmentKey'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input }) => {
    const resource = input.accesses?.find(access => access.resource)?.resource ?? '';
    // Resource specifiers look like proj/<key>:env/<key>:flag/<key>;<tags>.
    const part = (type: string) => {
      const value = new RegExp(`(?:^|:)${type}/([^:;]+)`).exec(resource)?.[1];
      return value && value !== '*' ? value : null;
    };
    return {
      type: 'feature_flag.changed',
      id: input._id,
      output: {
        auditLogEntryId: input._id,
        occurredAt: input.date,
        flagKey: part('flag'),
        projectKey: part('proj'),
        environmentKey: part('env'),
        flagName: input.name ?? null,
        actions: (input.accesses ?? []).flatMap(access =>
          access.action ? [access.action] : []
        ),
        title: input.title ?? null,
        comment: input.comment ?? null,
        memberEmail: input.member?.email ?? null
      }
    };
  })
  .build();
