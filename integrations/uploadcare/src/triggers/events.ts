import { createHash, randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let types = ['file.uploaded', 'file.info_updated', 'file.deleted'] as const;

let fileSchema = z.looseObject({
  uuid: z.string().min(1),
  original_filename: z.string().nullish(),
  size: z.number().nullish(),
  mime_type: z.string().nullish(),
  is_image: z.boolean().nullish(),
  datetime_uploaded: z.string().nullish(),
  datetime_removed: z.string().nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
  appdata: z.record(z.string(), z.unknown()).nullish()
});
let envelopeSchema = z.looseObject({
  hook: z.looseObject({ event: z.string() }),
  data: fileSchema,
  file: z.string().nullish()
});
let eventSchema = z.object({
  eventId: z.string(),
  type: z.enum(types),
  cdnUrl: z.string().nullable(),
  file: fileSchema,
  previousValues: z.record(z.string(), z.unknown()).nullable()
});
let registrationSchema = z.object({
  secret: z.string().min(1),
  urls: z.array(z.string().url())
});
let outputSchema = z.object({
  fileId: z.string(),
  cdnUrl: z.string().nullable(),
  originalFilename: z.string().nullable(),
  size: z.number().nullable(),
  mimeType: z.string().nullable(),
  isImage: z.boolean().nullable(),
  uploadedAt: z.string().nullable(),
  removedAt: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  appData: z.record(z.string(), z.unknown()).nullable(),
  previousValues: z.record(z.string(), z.unknown()).nullable()
});

let identifier = (publicKey: string) => `uploadcare:project:${publicKey}`;
let eventUrl = (webhookUrl: string, type: string) => {
  let url = new URL(webhookUrl);
  url.searchParams.set('uploadcare_event', type);
  return url.toString();
};

let removeHooks = async (client: Client, urls: string[]) => {
  for (let url of urls) {
    try {
      await client.unsubscribeWebhook(url);
    } catch (error) {
      if (getUpstreamErrorStatus(error) !== 404) throw error;
    }
  }
};

export let fileEvents = triggerGroup(spec, {
  key: 'file_events',
  name: 'File Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => ({
        targets: [
          {
            name: 'Uploadcare project',
            webhookTargetIdentifier: identifier(ctx.auth.publicKey),
            webhookTargetPayload: {},
            metadata: {},
            targetOwnership: 'single_user' as const
          }
        ],
        nextPageToken: null
      }),
      webhookRegister: async ctx => {
        if (ctx.input.webhookTargetIdentifier !== identifier(ctx.auth.publicKey)) {
          throw createApiServiceError(
            'The Uploadcare project does not match this connection.'
          );
        }
        let client = new Client(ctx.auth);
        let secret = randomBytes(16).toString('hex');
        let urls: string[] = [];
        try {
          for (let type of types) {
            let url = eventUrl(ctx.input.webhookUrl, type);
            await client.subscribeWebhook({ targetUrl: url, event: type, secret });
            urls.push(url);
          }
        } catch (error) {
          await removeHooks(client, urls);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: identifier(ctx.auth.publicKey),
          webhookRegistrationPayload: { secret, urls }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'The saved Uploadcare webhook registration is invalid.'
        );
        await removeHooks(new Client(ctx.auth), saved.urls);
      }
    },
    process: async ctx => {
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) {
        return skipWebhook('uploadcare_registration_invalid', { status: 500 });
      }
      let request = ctx.input.request;
      let raw = Buffer.from(await request.arrayBuffer());
      let signature = request.headers.get('x-uc-signature') ?? '';
      if (
        !signature.startsWith('v1=') ||
        !verifyHmacSignature({
          signature: signature.slice(3),
          secret: saved.data.secret,
          payload: raw,
          digest: 'hex'
        })
      ) {
        return skipWebhook('uploadcare_signature_invalid', { status: 401 });
      }
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return skipWebhook('uploadcare_body_invalid', { status: 400 });
      }
      let parsed = envelopeSchema.safeParse(body);
      if (!parsed.success) {
        return skipWebhook('uploadcare_body_invalid', { status: 400 });
      }
      let type = types.find(value => value === parsed.data.hook.event);
      if (!type) return skipWebhook('uploadcare_event_unsupported', { status: 200 });
      let previous = z.record(z.string(), z.unknown()).safeParse(parsed.data.previous_values);
      let eventId = `${type}:${parsed.data.data.uuid}`;
      if (type === 'file.info_updated') {
        eventId += `:${createHash('sha256').update(raw).digest('hex')}`;
      }
      return {
        events: [
          {
            payload: {
              eventId,
              type,
              cdnUrl: parsed.data.file ?? null,
              file: parsed.data.data,
              previousValues: previous.success ? previous.data : null
            },
            idempotencyKey: eventId,
            matchers: []
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export let fileTriggers = [
  { type: types[0], key: 'file_uploaded', name: 'File Uploaded' },
  { type: types[1], key: 'file_info_updated', name: 'File Info Updated' },
  { type: types[2], key: 'file_deleted', name: 'File Deleted' }
].map(({ type, key, name }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(fileEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['fileId', 'mimeType'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.type === type;
    })
    .map(async ({ input }) => ({
      type: input.type,
      id: input.eventId,
      output: {
        fileId: input.file.uuid,
        cdnUrl: input.cdnUrl,
        originalFilename: input.file.original_filename ?? null,
        size: input.file.size ?? null,
        mimeType: input.file.mime_type ?? null,
        isImage: input.file.is_image ?? null,
        uploadedAt: input.file.datetime_uploaded ?? null,
        removedAt: input.file.datetime_removed ?? null,
        metadata: input.file.metadata ?? null,
        appData: input.file.appdata ?? null,
        previousValues: input.previousValues
      }
    }))
    .build()
);
