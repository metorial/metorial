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

const resourceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const accountId = resourceId;
const secretSchema = z
  .string()
  .trim()
  .regex(/^whsec_[A-Za-z0-9+/]{20,}={0,2}$/);
const setupSchema = z.object({
  accountId: accountId.describe(
    'Your Intelliprint account ID (the account field on a print job or mailing list).'
  ),
  signingSecret: secretSchema.describe(
    'The whsec_ signing secret from the Intelliprint webhook endpoint.'
  )
});
const headerId = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const letter = z.object({
  type: z.literal('letter.updated'),
  id: resourceId,
  account: accountId,
  print_id: resourceId,
  status: z.string().min(1),
  testmode: z.boolean().nullish(),
  reference: z.string().nullish(),
  postage_service: z.string().nullish(),
  envelope: z.string().nullish(),
  shipped_date: z.number().int().nullish(),
  returned: z.object({ date: z.number().int(), reason: z.string() }).nullish()
});
// Intelliprint's sample of a letter that was not returned keeps `returned` with null members.
// https://www.intelliprint.net/reference/prints/list
const emptyReturn = z.object({ date: z.null(), reason: z.null() });
const eventSchema = letter.extend({ deliveryId: headerId });
const outputSchema = z.object({
  letterId: resourceId,
  printId: resourceId,
  accountId,
  status: letter.shape.status,
  testMode: letter.shape.testmode,
  reference: letter.shape.reference,
  postageService: letter.shape.postage_service,
  envelope: letter.shape.envelope,
  shippedDate: letter.shape.shipped_date,
  returned: letter.shape.returned
});
const matcher = (accountId: string) => ({ accountId });
const accountPage = z.object({ data: z.array(z.object({ account: accountId })).max(1) });
const v1Header = /^v1,[A-Za-z0-9+/]{43}=$/;

// https://www.intelliprint.net/docs/webhooks
// https://www.intelliprint.net/developers
// https://docs.svix.com/receiving/verifying-payloads/how-manual
export const letterEvents = triggerGroup(spec, {
  key: 'letter_events',
  name: 'Letter Events',
  description: 'Receive status updates for letters in an Intelliprint account.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: setupSchema,
      fullConfigSchema: setupSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. In Intelliprint, go to **API Keys → Webhooks**. Copy your account ID from the `account` field of a print job or mailing list. The connected API key must be able to read a print job or mailing list in this account. If necessary, create an empty mailing list first.',
          '2. Create or edit an endpoint subscribed to `letter.updated`. Find its `whsec_` signing secret in the endpoint details. If you need to create the endpoint to get the secret, start with a private HTTPS URL you control.',
          '3. Save the account ID and signing secret here before saving or testing the callback URL in Intelliprint. The callback rejects requests until this setup is complete.',
          `4. Set the endpoint URL to \`${ctx.input.webhookUrl}\`. To stop delivery, disable or delete the endpoint in Intelliprint. If you rotate its secret, update the registration.`
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const saved = setupSchema.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError(
            'Provide a valid Intelliprint account ID and signing secret.'
          );
        return { webhookRegistrationPayload: saved.data };
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `intelliprint_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = setupSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      const raw = Buffer.from(await request.arrayBuffer());
      const prefix = request.headers.has('svix-id') ? 'svix' : 'webhook';
      const deliveryId = headerId.safeParse(request.headers.get(`${prefix}-id`));
      const timestamp = request.headers.get(`${prefix}-timestamp`);
      const signatures = (request.headers.get(`${prefix}-signature`) ?? '')
        .split(/\s+/)
        .filter(value => v1Header.test(value));
      if (
        !deliveryId.success ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !signatures.length
      )
        return skip('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('timestamp_outside_window', 401);
      const secret = Buffer.from(saved.data.signingSecret.slice('whsec_'.length), 'base64');
      const signed = Buffer.concat([Buffer.from(`${deliveryId.data}.${timestamp}.`), raw]);
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret,
            signature,
            payload: signed,
            digest: 'base64',
            prefix: 'v1,'
          })
        )
      )
        return skip('signature_invalid', 401);

      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const discriminator = z.looseObject({ type: z.string() }).safeParse(payload);
      if (!discriminator.success) return skip('payload_invalid', 400);
      if (discriminator.data.type !== 'letter.updated') return skip('unsupported_event', 200);
      const body = discriminator.data;
      const parsed = letter.safeParse(
        emptyReturn.safeParse(body.returned).success ? { ...body, returned: null } : body
      );
      if (!parsed.success) return skip('payload_invalid', 400);
      if (parsed.data.account !== saved.data.accountId) return skip('account_mismatch', 403);
      return {
        events: [
          {
            payload: { ...parsed.data, deliveryId: deliveryId.data },
            idempotencyKey: deliveryId.data,
            matchers: [matcher(parsed.data.account)]
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = new Client(ctx.auth);
    // Both documented list APIs expose account ownership even for legacy connections.
    // The single projected field must serialize as fields=account, not fields[]=account.
    const queries = [
      () => client.listMailingLists({ limit: 1 }),
      () => client.listPrintJobs({ limit: 1, fields: 'account' }),
      () => client.listPrintJobs({ limit: 1, fields: 'account', testmode: true })
    ];
    for (const query of queries) {
      const parsed = accountPage.safeParse(await query());
      if (!parsed.success)
        throw createApiServiceError('Intelliprint returned invalid account ownership.');
      const row = parsed.data.data[0];
      if (row) return [matcher(row.account)];
    }
    return [];
  })
  .build();

export const letterUpdated = SlateTrigger.create(spec, {
  key: 'letter_updated',
  name: 'Letter Status Updated',
  description: 'Follow print and dispatch updates, including estimated delivery and returns.'
})
  .triggerGroup(letterEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['letterId', 'printId', 'accountId', 'status', 'testMode'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'letter.updated',
    id: input.deliveryId,
    output: {
      letterId: input.id,
      printId: input.print_id,
      accountId: input.account,
      status: input.status,
      testMode: input.testmode,
      reference: input.reference,
      postageService: input.postage_service,
      envelope: input.envelope,
      shippedDate: input.shipped_date,
      returned: input.returned
    }
  }))
  .build();
