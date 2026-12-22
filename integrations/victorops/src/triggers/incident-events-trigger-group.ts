import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const kinds = ['Incident-Triggered', 'Incident-Acknowledged', 'Incident-Resolved'] as const;
const kind = z.enum(kinds);
const slug = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]+$/)
  .transform(value => value.toLowerCase());
const apiId = z
  .string()
  .trim()
  .regex(/^[^\s]{1,256}$/);
const token = z.string().regex(/^[a-f0-9]{64}$/);
const userConfig = z.object({
  apiId: apiId.describe(
    'API ID from Integrations → API for the connected organization. Do not enter the API key.'
  ),
  organization: slug.describe(
    'Organization slug from the URL of the Splunk On-Call dashboard.'
  )
});
const registration = z.object({ apiIdHash: token, organization: slug, token });
const envelope = z.object({ event: z.string().min(1), organization: slug });
const eventSchema = envelope.extend({
  event: kind,
  incidentNumber: z.string().regex(/^\d+$/),
  timestamp: z
    .string()
    .trim()
    .min(1)
    .max(96)
    .refine(
      value =>
        !value.includes('${{') &&
        (/^\d+(?:\.\d+)?$/.test(value) || Number.isFinite(Date.parse(value)))
    )
});
const output = eventSchema.omit({ event: true });
const hash = (id: string) => createHash('sha256').update(id).digest('hex');
const matcher = (apiIdHash: string, organization: string) => ({ apiIdHash, organization });
const deliveryId = (event: z.infer<typeof eventSchema>) =>
  `${event.organization}:${event.incidentNumber}:${event.event}:${event.timestamp}`;

// https://portal.victorops.com/api-docs/victorops-api-v1.yaml
const getOrganization = async (client: Client) => {
  const teams = await client.listTeams();
  const teamSlugs = new Set(teams.map(team => team.slug));
  let probes = 0;
  for (const teamSlug of [...teamSlugs].slice(0, 8)) {
    let groups: string[];
    try {
      groups = await client.listRotationGroupIds(teamSlug);
    } catch (error) {
      if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) continue;
      throw error;
    }
    for (const groupId of groups.slice(0, 4)) {
      if (probes >= 8) break;
      probes++;
      let candidate: string;
      try {
        candidate = await client.getRotationGroupOrganization(teamSlug, groupId);
      } catch (error) {
        if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) continue;
        throw error;
      }
      const verified = slug.safeParse(candidate);
      if (!verified.success)
        throw createApiServiceError(
          'Splunk On-Call did not return a valid organization slug.'
        );
      return verified.data;
    }
    if (probes >= 8) break;
  }
  throw createApiServiceError(
    'Could not verify the Splunk On-Call organization. Use an API key that can read a team and its rotation group.'
  );
};

export const incidentEvents = triggerGroup(spec, {
  key: 'incident_events',
  name: 'Incident Events',
  description: 'Incidents triggered, acknowledged, and resolved in Splunk On-Call.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: registration,
      setup: async ctx => {
        const secret = randomBytes(32).toString('hex');
        const payloads = (
          [
            [kinds[0], `\${{STATE.INCIDENT_TIMESTAMP}}`],
            [kinds[1], `\${{STATE.ACK_TIMESTAMP}}`],
            [kinds[2], `\${{STATE.LAST_TIMESTAMP}}`]
          ] as const
        ).map(
          ([event, timestamp]) =>
            `- **${event}**: \`${JSON.stringify({ event, organization: 'YOUR_ORGANIZATION_SLUG', incidentNumber: `\${{STATE.INCIDENT_NAME}}`, timestamp })}\``
        );
        return {
          webhookSetupDocument: [
            '1. Enter the connected API ID and organization slug here. The connected key must be able to read an existing rotation group in that organization. Finish this setup before saving or testing the webhooks.',
            '2. As a Splunk On-Call Enterprise administrator, open Integrations → Outgoing Webhooks.',
            `3. Create one webhook per subscription below: use POST, content type application/json, and URL \`${ctx.input.webhookUrl}\`. Add a custom \`X-Callback-Token\` header with value \`${secret}\` to each webhook.`,
            '4. Use the matching JSON payload. Replace YOUR_ORGANIZATION_SLUG with the same slug you entered here:',
            ...payloads,
            '5. Save all three webhooks. Changes can take up to 10 minutes to take effect.'
          ].join('\n'),
          partialWebhookRegistrationPayload: { token: secret }
        };
      },
      finish: async ctx => {
        const user = userConfig.safeParse(ctx.input.userWebhookRegistrationPayload);
        const partial = registration
          .pick({ token: true })
          .safeParse(ctx.input.partialWebhookRegistrationPayload);
        if (!user.success || !partial.success)
          throw createApiServiceError(
            'Provide the Splunk On-Call API ID and organization slug from the same account.'
          );
        return {
          webhookRegistrationPayload: {
            apiIdHash: hash(user.data.apiId),
            organization: user.data.organization,
            token: partial.data.token
          }
        };
      }
    },
    // Custom outbound hooks support a configured header; escalation policy signing is a
    // different feature and is not sent by these subscriptions.
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, code: number, headers?: Record<string, string>) => {
        const key = `victorops_webhook_${reason}`;
        ctx.warn(key);
        return skipWebhook(key, { status: code, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      const received = request.headers.get('x-callback-token');
      if (
        !received ||
        !/^[a-f0-9]{64}$/.test(received) ||
        !timingSafeStringEqual(saved.data.token, received)
      )
        return reject('token_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('envelope_invalid', 400);
      if (parsed.data.organization !== saved.data.organization)
        return reject('organization_mismatch', 403);
      if (!kind.safeParse(parsed.data.event).success) return reject('event_unsupported', 200);
      const event = eventSchema.safeParse(raw);
      if (!event.success) return reject('event_invalid', 400);
      return {
        events: [
          {
            payload: event.data,
            matchers: [matcher(saved.data.apiIdHash, saved.data.organization)],
            idempotencyKey: deliveryId(event.data)
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const id = apiId.safeParse(ctx.auth?.apiId);
    if (!id.success || !ctx.auth?.token) return [];
    const organization = await getOrganization(
      new Client({ apiId: id.data, token: ctx.auth.token })
    );
    return [matcher(hash(id.data), organization)];
  })
  .build();

export const incidentTriggers = (
  [
    ['incident_triggered', 'Incident Triggered', kinds[0], 'incident.triggered'],
    ['incident_acknowledged', 'Incident Acknowledged', kinds[1], 'incident.acknowledged'],
    ['incident_resolved', 'Incident Resolved', kinds[2], 'incident.resolved']
  ] as const
).map(([key, name, event, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(incidentEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['incidentNumber'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.event === event;
    })
    .map(async ctx => {
      const { event: _event, ...fields } = ctx.input;
      return { type, id: deliveryId(ctx.input), output: fields };
    })
    .build()
);
