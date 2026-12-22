import { createHash } from 'node:crypto';
import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { invalid, repository } from '../lib/contracts';
import { webhookMatcher, webhookSecret } from '../lib/webhook-identity';
import { spec } from '../spec';
import { envelope, eventSchema, repositoryName } from './event-schemas';

const registration = z.object({ repositoryName, webhookSecret });

export const repositoryEvents = triggerGroup(spec, {
  key: 'repository_events',
  name: 'Repository Events',
  description: 'Receives Prismic page and release changes from a configured repository.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. Generate a unique 32-byte random secret in lowercase hex (for example `openssl rand -hex 32`). Use the same secret in this setup and in the credentials of each Prismic connection that should receive these events. Use the same repository name as in the connection.',
          '2. Complete this setup before saving or testing the URL. The URL rejects requests until setup is complete.',
          `3. As a Prismic repository administrator, open **Settings → Webhooks**, add a webhook at \`${ctx.input.webhookUrl}\`, enter that secret, and select the page and release events you wish to receive. Save it, then use **Trigger it** to test.`,
          '4. To stop deliveries, disable or delete the webhook in Prismic. For rotation, update the registration, connection credentials, and Prismic webhook together.'
        ].join('\n')
      }),
      finish: async ctx => {
        const saved = registration.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!saved.success) {
          invalid(
            'Provide the repository subdomain and a dedicated 64-character hexadecimal webhook secret.'
          );
        }
        return { webhookRegistrationPayload: saved.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `prismic_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      let raw: ArrayBuffer;
      let json: unknown;
      try {
        raw = await request.arrayBuffer();
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = envelope.safeParse(json);
      if (!parsed.success) return skip('envelope_invalid', 400);
      const body = parsed.data;
      // Prismic sends the configured secret in the JSON body, not a signature.
      if (!timingSafeStringEqual(saved.data.webhookSecret, body.secret))
        return skip('secret_invalid', 401);
      const repo = saved.data.repositoryName;
      const url = new URL(body.apiUrl);
      if (
        body.domain !== repo ||
        url.origin !== `https://${repo}.prismic.io` ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !['/api', '/api/v2'].includes(url.pathname)
      )
        return skip('repository_mismatch', 403);
      if (body.type === 'test-trigger')
        return { events: [], response: { status: 200, body: '' } };
      if (body.type !== 'api-update') return skip('event_unsupported', 200);
      const id = createHash('sha256').update(new Uint8Array(raw)).digest('hex');
      const payload = eventSchema.safeParse({ ...(json as object), id, repositoryName: repo });
      if (!payload.success) return skip('event_invalid', 400);
      if (!families.some(family => family.select(payload.data)))
        return skip('event_unsupported', 200);
      return {
        events: [
          {
            payload: payload.data,
            matchers: [webhookMatcher(repo, saved.data.webhookSecret)],
            idempotencyKey: id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const secret = webhookSecret.safeParse(ctx.auth.webhookSecret);
    if (!secret.success) return [];
    return [webhookMatcher(repository(ctx.config.repositoryName), secret.data)];
  })
  .build();

type Event = z.infer<typeof eventSchema>;
const families = [
  {
    key: 'pages_changed',
    type: 'pages.changed',
    name: 'Pages Changed',
    select: (event: Event) => !!event.documents?.length
  },
  {
    key: 'releases_changed',
    type: 'releases.changed',
    name: 'Releases Changed',
    select: (event: Event) =>
      !!(
        event.releases?.addition?.length ||
        event.releases?.update?.length ||
        event.releases?.deletion?.length
      )
  }
];

export const repositoryTriggers = families.map(family =>
  SlateTrigger.create(spec, { key: family.key, name: family.name })
    .triggerGroup(repositoryEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['repositoryName', 'documents'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && family.select(parsed.data);
    })
    .map(async ctx => ({ type: family.type, id: ctx.input.id, output: ctx.input }))
    .build()
);
