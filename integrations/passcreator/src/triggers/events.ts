import { createHash, createVerify } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const definitions = [
  { event: 'pass_created', key: 'pass_created', name: 'Pass Created' },
  { event: 'pass_voided', key: 'pass_voided', name: 'Pass Voided' },
  {
    event: 'pushnotification_registered',
    key: 'pass_added_to_wallet',
    name: 'Pass Added To Wallet'
  },
  {
    event: 'pushnotification_unregistered',
    key: 'pass_removed_from_wallet',
    name: 'Pass Removed From Wallet'
  },
  { event: 'app_scan_created', key: 'pass_scanned', name: 'Pass Scanned' }
] as const;
const names = definitions.map(d => d.event);

const eventSchema = z.object({
  event: z.enum(names),
  deliveryKey: z.string(),
  data: z.record(z.string(), z.unknown())
});
const outputSchema = z.object({
  passId: z.string().nullable(),
  templateId: z.string().nullable(),
  templateName: z.string().nullable(),
  userProvidedId: z.string().nullable(),
  operatingSystem: z.string().nullable(),
  scanStatus: z.number().nullable(),
  appScanId: z.string().nullable(),
  createdOn: z.string().nullable(),
  data: z.record(z.string(), z.unknown()).describe('All fields sent by Passcreator')
});
const registration = z.object({
  publicKey: z.string().min(1),
  urls: z.array(z.string().url()).min(1)
});
const signed = z.object({
  signature: z.string().regex(/^[a-f0-9]+$/i),
  signedData: z.string()
});
const publicKeySchema = z.object({ publicKey: z.string().min(1) });
const hooksSchema = z.array(z.object({ target_url: z.string().nullish() }));

const identifier = (publicKey: string) =>
  `passcreator:${createHash('sha256').update(publicKey.trim()).digest('hex')}`;

const getPublicKey = async (client: Client) =>
  parseWithServiceError(
    publicKeySchema,
    await client.getWebhookPublicKey(),
    'Passcreator returned no webhook public key.'
  ).publicKey;

const removeHooks = async (client: Client, urls: string[]) => {
  const hooks = parseWithServiceError(
    hooksSchema,
    await client.listWebhooks(),
    'Passcreator returned an invalid webhook list.'
  );
  for (const url of urls) {
    if (hooks.some(hook => hook.target_url === url)) await client.unsubscribeWebhook(url);
  }
};

const reject = (reason: string, status: number) =>
  skipWebhook(`passcreator_webhook_${reason}`, { status, body: '' });

export const passEvents = triggerGroup(spec, {
  key: 'pass_events',
  name: 'Pass Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Passcreator page token.');
        const id = identifier(await getPublicKey(new Client(ctx.auth)));
        return {
          targets: [
            {
              name: 'Passcreator account',
              webhookTargetIdentifier: id,
              webhookTargetPayload: {},
              metadata: {},
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        if (!ctx.input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Passcreator webhooks need an HTTPS URL.');
        const client = new Client(ctx.auth);
        const publicKey = await getPublicKey(client);
        if (identifier(publicKey) !== ctx.input.webhookTargetIdentifier)
          throw createApiServiceError('The Passcreator account changed.');
        const urls: string[] = [];
        try {
          for (const event of names) {
            // Deliveries do not name their event, so each subscription gets its own URL.
            const url = new URL(ctx.input.webhookUrl);
            url.searchParams.set('event', event);
            await client.subscribeWebhook(event, url.toString(), {
              retryEnabled: true,
              signPayload: true
            });
            urls.push(url.toString());
          }
        } catch (error) {
          await removeHooks(client, urls);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: ctx.input.webhookTargetIdentifier,
          webhookRegistrationPayload: { publicKey, urls }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError('Invalid saved Passcreator webhook registration.');
        const client = new Client(ctx.auth);
        if (identifier(await getPublicKey(client)) !== identifier(saved.data.publicKey))
          throw createApiServiceError('The Passcreator account does not match this webhook.');
        await removeHooks(client, saved.data.urls);
      }
    },
    process: async ctx => {
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const event = z.enum(names).safeParse(new URL(request.url).searchParams.get('event'));
      if (!event.success) return reject('event_unsupported', 200);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return reject('body_invalid', 400);
      }
      const envelope = signed.safeParse(body);
      if (!envelope.success) return reject('signature_invalid', 401);
      const { signature, signedData } = envelope.data;
      if (
        !createVerify('SHA1').update(signedData).verify(saved.data.publicKey, signature, 'hex')
      )
        return reject('signature_invalid', 401);
      let data: unknown;
      try {
        data = JSON.parse(signedData);
      } catch {
        return reject('body_invalid', 400);
      }
      const record = z.record(z.string(), z.unknown()).safeParse(data);
      if (!record.success) return reject('body_invalid', 400);
      const deliveryKey = createHash('sha256')
        .update(`${event.data}\n${signedData}`)
        .digest('hex');
      return {
        events: [
          {
            payload: { event: event.data, deliveryKey, data: record.data },
            idempotencyKey: deliveryKey,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

const text = (...values: unknown[]) =>
  values.find((value): value is string => typeof value === 'string' && value !== '') ?? null;

export const passTriggers = definitions.map(({ event, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(passEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['passId', 'templateId'])
    .matches(payload => eventSchema.safeParse(payload).data?.event === event)
    .map(async ({ input: { deliveryKey, data } }) => ({
      id: deliveryKey,
      type: key.replace('_', '.'),
      output: {
        passId: text(data.identifier, data.passId),
        templateId: text(data.passTemplateGuid),
        templateName: text(data.passTemplate, data.passTemplateName),
        userProvidedId: text(data.userProvidedId, data.passUserProvidedId),
        operatingSystem: text(data.operatingSystem),
        scanStatus: typeof data.scanStatus === 'number' ? data.scanStatus : null,
        appScanId: text(data.appScanId),
        createdOn: text(data.createdOn),
        data
      }
    }))
    .build()
);
