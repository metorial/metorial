import { Buffer } from 'node:buffer';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const eventNames = [
  'MemberAdd',
  'ReferralAdd',
  'ReferralStatusChange',
  'RewardIssue'
] as const;

const registration = z.object({
  publicKey: z
    .string()
    .trim()
    .min(1)
    .describe('The public API key used by this Referral Rock connection.'),
  signatureKeys: z
    .string()
    .trim()
    .min(1)
    .describe('The Signature Key of each webhook you added, separated by commas.')
});

const data = z
  .object({ Id: z.string().min(1) })
  .catchall(z.unknown())
  .describe('Record as sent by Referral Rock');
const eventSchema = z.object({ eventName: z.enum(eventNames), data });

const matcher = (publicKey: string) => ({ account: seenEntryKey(publicKey) });

export const referralEvents = triggerGroup(spec, {
  key: 'referral_events',
  name: 'Referral Program Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            '1. In Referral Rock, open **Settings > Integrations**, select **Manage your Webhooks**, then **Add Webhook**.',
            `2. Use the URL \`${input.webhookUrl}\` and add one webhook for each event you need: ${eventNames.join(', ')}.`,
            '3. In the webhook list, reveal the **Signature Key** of each webhook and enter the keys here, separated by commas, together with your public API key.',
            '4. To stop deliveries, delete the webhooks in Referral Rock.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        if (!input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS destination for Referral Rock webhooks.');
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registration,
            input.userWebhookRegistrationPayload,
            'Enter the public API key and the webhook Signature Key.'
          )
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number) => {
        ctx.warn(`referralrock_webhook_${reason}`);
        return skipWebhook(`referralrock_webhook_${reason}`, { status, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const signature = request.headers.get('rr-signature') ?? '';
      const raw = Buffer.from(await request.arrayBuffer());
      const keys = saved.data.signatureKeys
        .split(',')
        .map(key => key.trim())
        .filter(Boolean);
      // The signed content ends with the event name, so the match identifies the event.
      const eventName = eventNames.find(name =>
        keys.some(secret =>
          verifyHmacSignature({
            secret,
            signature,
            payload: Buffer.concat([raw, Buffer.from(`.${name}`)]),
            algorithm: 'sha512',
            digest: 'base64'
          })
        )
      );
      if (!eventName) return skip('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return skip('json_invalid', 400);
      }
      const parsed = data.safeParse(body);
      if (!parsed.success) return skip('body_invalid', 400);
      const { Password: _password, PrivateCode: _privateCode, ...record } = parsed.data;
      return {
        events: [
          {
            payload: { eventName, data: record },
            matchers: [matcher(saved.data.publicKey)],
            idempotencyKey: `${eventName}:${seenEntryKey(raw.toString('utf8'))}`
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ({ auth }) => {
    const [publicKey = ''] = Buffer.from(auth.token, 'base64').toString('utf8').split(':');
    return [matcher(publicKey.trim())];
  })
  .build();

export const referralTriggers = (
  [
    ['MemberAdd', 'member_added', 'Member Added', 'member.added'],
    ['ReferralAdd', 'referral_added', 'Referral Added', 'referral.added'],
    [
      'ReferralStatusChange',
      'referral_status_changed',
      'Referral Status Changed',
      'referral.status_changed'
    ],
    ['RewardIssue', 'reward_issued', 'Reward Issued', 'reward.issued']
  ] as const
).map(([eventName, key, name, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(referralEvents)
    .input(eventSchema)
    .output(data)
    .eventAttributes(['Id'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.eventName === eventName;
    })
    .map(async ({ input }) => ({
      type,
      id: `${input.data.Id}:${seenEntryKey(JSON.stringify(input.data))}`,
      output: input.data
    }))
    .build()
);
