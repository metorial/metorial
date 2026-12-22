import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const type = 'NEW_IMAGE';
const tokenParam = 'webhook_token';
const id = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
const httpsUrl = z.url({ protocol: /^https$/ });
const secret = z.string().regex(/^[0-9a-f]{64}$/);
const target = z.object({ templateId: id });
const registration = target.extend({
  hookId: id,
  receiver: httpsUrl,
  token: secret
});
const output = target.extend({
  imageId: id,
  imageUrl: httpsUrl,
  thumbnailUrl: httpsUrl.nullish(),
  retinaThumbnailUrl: httpsUrl.nullish(),
  metadata: z.string().nullish(),
  pageIndex: z.number().int().nonnegative().optional(),
  width: z.number().int().positive(),
  height: z.number().int().positive()
});
const imageFields = output.omit({ templateId: true, imageId: true }).extend({ id });
const notification = z.union([
  target.extend({ pages: z.array(imageFields).min(1) }),
  imageFields.extend(target.shape)
]);
const created = z.object({
  uid: id,
  targetUrl: httpsUrl,
  designUid: id,
  eventType: z.literal(type)
});

const receiver = (value: string, token: string) => {
  const parsed = parseWithServiceError(
    httpsUrl,
    value,
    'DynaPictures requires an HTTPS callback URL.'
  );
  const url = new URL(parsed);
  if (url.username || url.password || url.hash || url.searchParams.has(tokenParam)) {
    throw createApiServiceError(
      'The DynaPictures callback URL cannot contain credentials, a fragment, or a webhook token.'
    );
  }
  url.searchParams.set(tokenParam, token);
  return url.href;
};
const removeHook = async (client: Client, receiverUrl: string, templateId: string) => {
  let response: unknown;
  try {
    response = await client.unsubscribeWebhook(receiverUrl, type, templateId);
  } catch (error) {
    // The provider can echo the subscriber URL, including its secret.
    throw createApiServiceError('DynaPictures could not remove the template webhook.', {
      upstreamStatus: getUpstreamErrorStatus(error)
    });
  }
  parseWithServiceError(
    z.object({ error: z.literal(false) }),
    response,
    'DynaPictures did not confirm template webhook removal.'
  );
};
const ensureTemplate = async (client: Client, templateId: string) => {
  parseWithServiceError(
    z.object({ id: z.literal(templateId) }),
    await client.getTemplate(templateId),
    'DynaPictures returned a different template.'
  );
};

export const templateImages = triggerGroup(spec, {
  key: 'template_images',
  name: 'Template Images',
  description:
    'Receive a notification when DynaPictures renders an image from a synced template.',
  eventSchema: output
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError(
            'DynaPictures template discovery does not support pagination.'
          );
        }
        let response: unknown;
        try {
          response = await new Client(ctx.auth).listTemplates();
        } catch (error) {
          if ([403, 404].includes(getUpstreamErrorStatus(error) ?? 0)) {
            return { targets: [], nextPageToken: null, isPartial: true };
          }
          throw error;
        }
        const templates = parseWithServiceError(
          z.array(z.object({ id, name: z.string() })),
          response,
          'DynaPictures returned an invalid template list.'
        );
        return {
          targets: [
            ...new Map(templates.map(template => [template.id, template])).values()
          ].map(template => ({
            webhookTargetIdentifier: template.id,
            webhookTargetPayload: { templateId: template.id },
            // The provider exposes subscriptions through user-owned API keys.
            targetOwnership: 'single_user' as const,
            name: template.name || template.id,
            metadata: { templateId: template.id }
          })),
          nextPageToken: null
        };
      },
      async webhookRegister(ctx) {
        const { templateId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid DynaPictures template target.'
        );
        if (ctx.input.webhookTargetIdentifier !== templateId) {
          throw createApiServiceError(
            'The selected DynaPictures template no longer matches this target.'
          );
        }
        const client = new Client(ctx.auth);
        await ensureTemplate(client, templateId);
        const token = randomBytes(32).toString('hex');
        const receiverUrl = receiver(ctx.input.webhookUrl, token);
        let response: unknown;
        try {
          response = await client.subscribeWebhook(receiverUrl, type, templateId);
        } catch (error) {
          throw createApiServiceError('DynaPictures could not create the template webhook.', {
            upstreamStatus: getUpstreamErrorStatus(error)
          });
        }
        const hook = created.safeParse(response);
        if (
          !hook.success ||
          hook.data.designUid !== templateId ||
          hook.data.targetUrl !== receiverUrl
        ) {
          await removeHook(client, receiverUrl, templateId);
          throw createApiServiceError(
            'DynaPictures did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: hook.data.uid,
          webhookRegistrationPayload: {
            templateId,
            hookId: hook.data.uid,
            receiver: ctx.input.webhookUrl,
            token
          }
        };
      },
      async webhookUnregister(ctx) {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid DynaPictures template webhook registration.'
        );
        const client = new Client(ctx.auth);
        await ensureTemplate(client, saved.templateId);
        // Deletion uses the exact original subscription tuple. There is no hook-list API
        // to confirm an ambiguous failure, so an unconfirmed response remains retryable.
        await removeHook(client, receiver(saved.receiver, saved.token), saved.templateId);
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        const code = `dynapictures_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, {
          status,
          body: '',
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const tokens = new URL(request.url).searchParams.getAll(tokenParam);
      if (tokens.length !== 1 || !timingSafeStringEqual(saved.data.token, tokens[0])) {
        return reject('token_invalid', 401);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('json_invalid', 400);
      }
      const parsed = notification.safeParse(raw);
      if (!parsed.success) return reject('envelope_invalid', 400);
      if (parsed.data.templateId !== saved.data.templateId)
        return reject('target_mismatch', 403);
      const { templateId } = parsed.data;
      const images = 'pages' in parsed.data ? parsed.data.pages : [parsed.data];
      return {
        events: [...new Map(images.map(image => [image.id, image])).values()].map(
          ({ id: imageId, ...image }) => ({
            payload: { ...image, templateId, imageId },
            matchers: [],
            idempotencyKey: `${templateId}:${imageId}`
          })
        ),
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic delivery is routed through template target subscriptions.
  .routingMatchers(async () => [])
  .build();

export const templateImageCreated = SlateTrigger.create(spec, {
  key: 'template_image_created',
  name: 'Template Image Created'
})
  .triggerGroup(templateImages)
  .input(output)
  .output(output)
  .eventAttributes(['imageId', 'templateId'])
  .matches(value => output.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'template_image.created',
    id: `${input.templateId}:${input.imageId}`,
    output: input
  }))
  .build();
