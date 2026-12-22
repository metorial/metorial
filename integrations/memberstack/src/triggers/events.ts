import { createHash } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const credentialPrefix = 'memberstack:webhook:v1:';
const matcher = (credentialFingerprint: string) => ({ credentialFingerprint });
const userConfig = z.object({
  signingSecret: z
    .string()
    .trim()
    .regex(/^whsec_[A-Za-z0-9+/]{16,256}={0,2}$/)
    .refine(value => value.slice(6).replace(/=+$/, '').length % 4 !== 1)
    .describe('Endpoint signing secret from Developer → Webhooks.'),
  credentialFingerprint: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .describe('Fingerprint printed by the setup command. Do not enter the secret API key.')
});
const definitions = [
  ['member.created', 'member_created', 'Member Created'],
  ['member.updated', 'member_updated', 'Member Updated'],
  ['member.deleted', 'member_deleted', 'Member Deleted'],
  ['member.plan.added', 'member_plan_added', 'Member Plan Added'],
  ['member.plan.updated', 'member_plan_updated', 'Member Plan Updated'],
  ['member.plan.canceled', 'member_plan_canceled', 'Member Plan Canceled'],
  ['team.member.added', 'team_member_added', 'Team Member Added'],
  ['team.member.removed', 'team_member_removed', 'Team Member Removed']
] as const;
const eventTypeSchema = z.enum(definitions.map(([type]) => type));
const deliveryId = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const resourceId = z.string().min(1).max(256);
const dataSchema = z.looseObject({});
const envelope = z.object({
  event: z.string().min(1),
  timestamp: z.number().int().nonnegative().optional(),
  createdAt: z.iso.datetime({ offset: true }).optional(),
  reason: z.array(z.string()).optional(),
  payload: dataSchema.optional(),
  data: dataSchema.optional()
});
const member = z.object({
  id: resourceId,
  auth: z.object({ email: z.string().nullish() }).nullish(),
  email: z.string().nullish()
});
const plan = z.object({
  member,
  planConnectionId: resourceId.optional(),
  planConnection: z.object({
    id: resourceId.optional(),
    planId: resourceId,
    planConnectionId: resourceId.optional(),
    priceId: resourceId.nullish(),
    status: z.string().nullish()
  })
});
const team = z.object({
  memberId: resourceId,
  teamId: resourceId,
  ownerId: resourceId.optional()
});
const output = z.object({
  deliveryId,
  eventType: eventTypeSchema,
  timestamp: z.number().int().nonnegative().optional(),
  createdAt: z.iso.datetime({ offset: true }).optional(),
  memberId: resourceId,
  email: z.string().optional(),
  planId: resourceId.optional(),
  planConnectionId: resourceId.optional(),
  priceId: resourceId.optional(),
  status: z.string().optional(),
  teamId: resourceId.optional(),
  ownerId: resourceId.optional(),
  reason: z.array(z.string()).optional(),
  data: dataSchema
});

export const memberstackEvents = triggerGroup(spec, {
  key: 'memberstack_events',
  name: 'Memberstack Events',
  description: 'Receive member, plan, and team membership changes from Memberstack.',
  eventSchema: output
})
  .webhook({
    manualRegistration: {
      userConfigSchema: userConfig,
      fullConfigSchema: userConfig,
      async setup({ input }) {
        return {
          partialWebhookRegistrationPayload: {},
          webhookSetupDocument: [
            '1. In the Memberstack app used by your connection, open **Developer → Webhooks**. Deliveries do not identify Test versus Live mode, so use a separate Memberstack app if your test callbacks must be isolated from production activity.',
            '2. Create a dedicated endpoint using a temporary HTTPS URL you control, or use an existing dedicated endpoint. Copy its `whsec_` signing secret. Do not save or test the final URL until setup is complete.',
            '3. Run this command locally with Bash and OpenSSL. Enter the secret API key used by the receiving connection when prompted. Copy only the fingerprint it prints:',
            '',
            '   ```sh',
            `   bash -c 'set -o pipefail; read -rsp "Memberstack API key: " key || exit 1; printf "\\n" >&2; printf "%s%s" "$1" "$key" | openssl dgst -sha256 -r | cut -d " " -f 1' _ '${credentialPrefix}'`,
            '   ```',
            '',
            '4. Submit the signing secret and fingerprint, then finish setup.',
            `5. In Memberstack, edit the endpoint URL to \`${input.webhookUrl}\`, select the events you want, and save. Test a subscribed event from the Memberstack dashboard.`
          ].join('\n')
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            userConfig,
            input.userWebhookRegistrationPayload,
            'Enter the endpoint signing secret and the 64-character credential fingerprint.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `memberstack_webhook_${reason}`;
        if (status === 200) ctx.info(code);
        else ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      const saved = userConfig.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const id = deliveryId.safeParse(request.headers.get('svix-id'));
      const timestamp = request.headers.get('svix-timestamp') ?? '';
      const signatures = (request.headers.get('svix-signature') ?? '').split(/\s+/);
      const candidates = signatures.filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (!id.success || !/^\d{1,12}$/.test(timestamp) || !candidates.length)
        return skip('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('timestamp_invalid', 401);
      let raw: Uint8Array;
      try {
        raw = new Uint8Array(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      const signed = Buffer.concat([Buffer.from(`${id.data}.${timestamp}.`), raw]);
      const secret = Buffer.from(saved.data.signingSecret.slice(6), 'base64');
      // Svix uses a unique key per endpoint. The signed envelope has no app or
      // endpoint ID: verification with this saved key is the identity check.
      if (
        !candidates.some(signature =>
          verifyHmacSignature({
            secret,
            payload: signed,
            signature,
            digest: 'base64',
            prefix: 'v1,'
          })
        )
      ) {
        return skip('signature_invalid', 401);
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const parsed = envelope.safeParse(body);
      if (!parsed.success) return skip('payload_invalid', 400);
      const event = eventTypeSchema.safeParse(parsed.data.event);
      if (!event.success) return skip('event_unsupported', 200);
      // Memberstack publishes examples with both keys for the event data.
      const data = parsed.data.payload ?? parsed.data.data;
      if (
        !data ||
        (parsed.data.timestamp === undefined && parsed.data.createdAt === undefined)
      )
        return skip('payload_invalid', 400);
      const base = {
        deliveryId: id.data,
        eventType: event.data,
        timestamp: parsed.data.timestamp,
        createdAt: parsed.data.createdAt,
        reason: parsed.data.reason,
        data
      };
      let payload: z.infer<typeof output>;
      if (event.data.startsWith('member.plan.')) {
        const result = plan.safeParse(data);
        if (!result.success) return skip('payload_invalid', 400);
        const { member: target, planConnection } = result.data;
        payload = {
          ...base,
          memberId: target.id,
          email: target.email ?? target.auth?.email ?? undefined,
          planId: planConnection.planId,
          planConnectionId:
            planConnection.planConnectionId ??
            result.data.planConnectionId ??
            planConnection.id,
          priceId: planConnection.priceId ?? undefined,
          status: planConnection.status ?? undefined
        };
      } else if (event.data.startsWith('team.')) {
        const result = team.safeParse(data);
        if (!result.success) return skip('payload_invalid', 400);
        payload = { ...base, ...result.data };
      } else {
        const result = member.safeParse(data);
        if (!result.success) return skip('payload_invalid', 400);
        payload = {
          ...base,
          memberId: result.data.id,
          email: result.data.auth?.email ?? result.data.email ?? undefined
        };
      }
      return {
        events: [
          {
            payload,
            idempotencyKey: id.data,
            matchers: [matcher(saved.data.credentialFingerprint)]
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    matcher(createHash('sha256').update(credentialPrefix).update(auth.token).digest('hex'))
  ])
  .build();

export const memberstackTriggers = definitions.map(([type, key, name]) => {
  const schema = output.extend({ eventType: z.literal(type) });
  return SlateTrigger.create(spec, { key, name, description: `Receive the ${type} event.` })
    .triggerGroup(memberstackEvents)
    .input(schema)
    .output(schema)
    .eventAttributes(['memberId', 'planId', 'teamId'])
    .matches(payload => schema.safeParse(payload).success)
    .map(async ({ input }) => ({ type, id: input.deliveryId, output: input }))
    .build();
});
