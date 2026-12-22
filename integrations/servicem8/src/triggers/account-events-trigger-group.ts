import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const uuid = z.uuid();
const registrationSchema = z.object({
  accountUuid: uuid.describe('The account UUID returned by Get Account.'),
  signingSecret: z
    .string()
    .min(1)
    .max(1024)
    .describe('The App Secret of your hosted ServiceM8 add-on.')
});
const jwtPattern = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/;
const jwtHeader = z.object({
  alg: z.literal('HS256'),
  crit: z.never().optional(),
  b64: z.literal(true).optional()
});
const envelope = z.object({
  eventVersion: z.literal('1.0'),
  eventName: z.string(),
  auth: z.object({ accountUUID: uuid }),
  eventArgs: z.unknown().optional()
});
const parseTimestamp = (value: string) => value.replace(' ', 'T') + 'Z';
const entrySchema = z.object({
  uuid,
  changed_fields: z.array(z.string().min(1)).min(1),
  time: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    .refine(value => z.iso.datetime().safeParse(parseTimestamp(value)).success)
});
const eventArgsSchema = z.object({
  object: z.string(),
  entry: z.tuple([entrySchema])
});
const outputSchema = z.object({
  accountUuid: uuid,
  recordUuid: uuid,
  changedFields: z.array(z.string()),
  changedAt: z.iso.datetime()
});
const eventSchema = outputSchema.extend({ object: z.enum(['job', 'company']) });
const fieldByObject = { job: 'status', company: 'name' } as const;
// Failed deliveries are retried for up to 72 hours.
const replayWindowMs = 72 * 60 * 60_000;

const matcher = (accountUuid: string) => ({ accountUuid: accountUuid.toLowerCase() });
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.accountUuid}:${event.object}:${event.recordUuid}:${event.changedAt}`;
const parseSegment = (part: string): unknown =>
  JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(part, 'base64url')));

export const accountEvents = triggerGroup(spec, {
  key: 'account_events',
  name: 'Account Events',
  description:
    'Receive job status and client name changes from a configured ServiceM8 add-on.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. In ServiceM8 Partner Portal, create or select your own web-service-hosted add-on and configure its OAuth activation.',
          '2. Run Get Account using the connection for that account. Enter its UUID and the add-on’s App Secret from Store Connect here, then finish this setup.',
          '3. Only after finishing setup, set the add-on Callback URL to the HTTPS URL below. The endpoint rejects deliveries before setup is finished.',
          `   \`${ctx.input.webhookUrl}\``,
          '4. In the add-on manifest, set `webhooks` to `[{"object":"job","fields":["status"]},{"object":"company","fields":["name"]}]` for both events, or include only the entry you need. Publish the manifest and install or enable the add-on for the account.',
          '5. To stop deliveries, remove those entries from the manifest or disable the add-on in ServiceM8.',
          'See the [manifest reference](https://developer.servicem8.com/docs/manifest-reference#webhooks) and [hosted add-on setup](https://developer.servicem8.com/docs/web-service-hosted-add-ons).'
        ].join('\n\n')
      }),
      finish: async ctx => {
        const config = registrationSchema.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!config.success) {
          throw createApiServiceError(
            'Enter the ServiceM8 account UUID and hosted add-on App Secret.'
          );
        }
        return {
          webhookRegistrationPayload: {
            ...config.data,
            ...matcher(config.data.accountUuid)
          }
        };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const config = registrationSchema.safeParse(webhookRegistrationPayload);
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `servicem8_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      if (!config.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });

      let body: string;
      try {
        body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          await request.arrayBuffer()
        );
      } catch {
        return reject('body_invalid', 400);
      }
      const match = jwtPattern.exec(body);
      if (!match || match[0] !== body) return reject('jwt_invalid', 401);
      const [, header, data, signature] = match;
      if (!header || !data || !signature) return reject('jwt_invalid', 401);
      try {
        if (!jwtHeader.safeParse(parseSegment(header)).success)
          return reject('jwt_invalid', 401);
      } catch {
        return reject('jwt_invalid', 401);
      }
      const signatureBytes = Buffer.from(signature, 'base64url');
      if (
        signatureBytes.toString('base64url') !== signature ||
        !verifyHmacSignature({
          secret: config.data.signingSecret,
          payload: `${header}.${data}`,
          digest: 'base64',
          signature: signatureBytes.toString('base64')
        })
      ) {
        return reject('signature_invalid', 401);
      }

      let raw: unknown;
      try {
        raw = parseSegment(data);
      } catch {
        return reject('payload_invalid', 400);
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('payload_invalid', 400);
      const account = matcher(parsed.data.auth.accountUUID);
      if (account.accountUuid !== matcher(config.data.accountUuid).accountUuid) {
        return reject('account_mismatch', 403);
      }
      if (parsed.data.eventName.toLowerCase() !== 'webhook_subscription') {
        return reject('event_unsupported', 200);
      }
      const args = eventArgsSchema.safeParse(parsed.data.eventArgs);
      if (!args.success) return reject('payload_invalid', 400);
      const object = args.data.object.toLowerCase();
      const [entry] = args.data.entry;
      const changedAt = parseTimestamp(entry.time);
      if (Math.abs(Date.now() - Date.parse(changedAt)) > replayWindowMs) {
        // Acknowledge: an error response keeps the retries coming and can cancel the hook.
        return reject('timestamp_outside_window', 200);
      }
      if (object !== 'job' && object !== 'company') return reject('event_unsupported', 200);
      if (!entry.changed_fields.includes(fieldByObject[object]))
        return reject('event_unsupported', 200);

      const payload: z.infer<typeof eventSchema> = {
        ...account,
        object,
        recordUuid: entry.uuid.toLowerCase(),
        changedAt,
        changedFields: [...new Set(entry.changed_fields)].sort()
      };
      return {
        events: [{ payload, matchers: [account], idempotencyKey: eventId(payload) }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const accounts = await new Client(ctx.auth).list('vendor');
    const account = uuid.safeParse(accounts.length === 1 ? accounts[0]?.uuid : undefined);
    if (!account.success) {
      throw createApiServiceError('ServiceM8 did not return a single account UUID.');
    }
    return [matcher(account.data)];
  })
  .build();

const changed = (
  object: 'job' | 'company',
  key: string,
  name: string,
  description: string,
  type: string
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(accountEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['accountUuid', 'recordUuid', 'changedFields'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return (
        parsed.success &&
        parsed.data.object === object &&
        parsed.data.changedFields.includes(fieldByObject[object])
      );
    })
    .map(async ({ input }) => {
      const { object: _object, ...output } = input;
      return { type, id: eventId(input), output };
    })
    .build();

export const jobStatusChanged = changed(
  'job',
  'job_status_changed',
  'Job Status Changed',
  'Runs when a job moves to a different status.',
  'job.status_changed'
);
export const clientNameChanged = changed(
  'company',
  'client_name_changed',
  'Client Name Changed',
  'Runs when a client’s name changes.',
  'client.name_changed'
);
