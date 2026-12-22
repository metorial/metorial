import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { BannerbearClient, resourcePaths } from '../lib/client';
import { reject as validationError } from '../lib/contracts';
import { projectWebhookDigest, projectWebhookKey } from '../lib/webhook-identity';
import { spec } from '../spec';
import {
  assetKind,
  listTargets,
  registerHook,
  registration,
  assetUid as uid,
  unregisterHook
} from './registration';

const types = {
  image: ['Image Completed', 'image_url'],
  collection: ['Collection Completed', null],
  video: ['Video Completed', 'video_url'],
  animated_gif: ['Animated GIF Completed', 'image_url'],
  movie: ['Movie Completed', 'movie_url'],
  screenshot: ['Screenshot Completed', 'screenshot_image_url']
} as const;
const kinds = assetKind.options;
const url = z.url({ protocol: /^https?$/ });
const timestamp = z.iso.datetime({ offset: true });
const envelope = z.object({
  uid,
  self: z.string().min(1),
  status: z.string().optional(),
  movie_url: url.nullish(),
  video_url: url.nullish(),
  image_url: url.nullish(),
  screenshot_image_url: url.nullish(),
  // https://developers.bannerbear.com/v2/#the-collection-object uses a space-delimited UTC value.
  created_at: z.preprocess(
    value =>
      typeof value === 'string'
        ? value.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/, '$1T$2Z')
        : value,
    timestamp.optional()
  ),
  template: uid.nullish(),
  template_set: uid.nullish(),
  images: z.array(z.object({ uid, image_url: url.nullish() })).optional()
});
const outputSchema = z.object({
  kind: assetKind,
  assetUid: uid,
  templateUid: uid.nullish(),
  templateSetUid: uid.nullish(),
  createdAt: timestamp.optional(),
  assetUrl: url.nullish(),
  images: envelope.shape.images
});
const eventSchema = outputSchema.extend({ webhookDigest: z.string().regex(/^[a-f0-9]{64}$/) });
const eventId = (kind: string, assetUid: string) => `bannerbear:${kind}:${assetUid}:completed`;

// https://developers.bannerbear.com/v2/#webhooks
// https://www.bannerbear.com/help/articles/214-where-can-i-find-my-project-webhook/
export const assetEvents = triggerGroup(spec, {
  key: 'asset_events',
  name: 'Asset Events',
  description: 'Receive notifications when a Bannerbear V2 asset finishes rendering.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx => listTargets(ctx.auth, ctx.input.pageToken),
      webhookRegister: ctx => registerHook(ctx.auth, ctx.input, code => ctx.warn(code)),
      webhookUnregister: ctx => unregisterHook(ctx.auth, ctx.input.webhookRegistrationPayload)
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `bannerbear_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const authorization = request.headers.get('authorization');
      const bearer = authorization && /^Bearer ([^\s,]+)$/i.exec(authorization)?.[1];
      // V2 authenticates the project with its dedicated bearer key. It sends
      // no signed timestamp, delivery ID, or separate project ID.
      if (
        !bearer ||
        !projectWebhookKey.safeParse(bearer).success ||
        !timingSafeStringEqual(saved.data.webhookDigest, projectWebhookDigest(bearer))
      )
        return reject('key_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = envelope.safeParse(raw);
      if (!parsed.success) return reject('payload_invalid', 400);
      const data = parsed.data;
      const permalink = (kind: keyof typeof types) =>
        `https://api.bannerbear.com/v2${resourcePaths[kind]}/${data.uid}`;
      // The V2 movie example uses an image permalink; only accept that alias
      // when the response has the distinct movie_url field.
      const kind =
        data.movie_url !== undefined && data.self === permalink('image')
          ? 'movie'
          : kinds.find(kind => data.self === permalink(kind));
      if (!kind) return reject('event_unsupported', 200);
      if (kind !== saved.data.kind) return reject('event_mismatch', 403);
      if (data.status !== 'completed') return reject('event_unsupported', 200);
      const assetUrlKey = types[kind][1];
      return {
        response: { status: 200, body: '' },
        events: [
          {
            // Automatic deliveries route through the verified target subscription.
            matchers: [],
            idempotencyKey: eventId(kind, data.uid),
            payload: {
              kind,
              assetUid: data.uid,
              templateUid: data.template,
              templateSetUid: data.template_set,
              createdAt: data.created_at,
              assetUrl: assetUrlKey ? data[assetUrlKey] : undefined,
              images: data.images,
              webhookDigest: saved.data.webhookDigest
            }
          }
        ]
      };
    }
  })
  .routingMatchers(async () => []) // Automatic routing uses target subscriptions.
  .build();

export const assetTriggers = kinds.map(kind =>
  SlateTrigger.create(spec, { key: `${kind}_completed`, name: types[kind][0] })
    .triggerGroup(assetEvents)
    .input(eventSchema.extend({ kind: z.literal(kind) }))
    .output(outputSchema)
    .eventAttributes(['assetUid', 'templateUid', 'templateSetUid'])
    .matches(payload => eventSchema.safeParse(payload).data?.kind === kind)
    .map(async ({ auth, input }) => {
      const { webhookDigest: _, ...output } = input;
      if (auth.keyType !== 'project')
        validationError('The Bannerbear event needs a Bannerbear Project API Key connection.');
      // Confirm the API key can see this asset before exposing a delivery.
      await new BannerbearClient(auth).getResource(kind, output.assetUid);
      return { id: eventId(kind, output.assetUid), type: `${kind}.completed`, output };
    })
    .build()
);
