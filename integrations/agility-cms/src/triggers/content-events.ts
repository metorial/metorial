import { SlateTrigger, skipWebhook, triggerGroup, verifyHmacSignature } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { listTargets, register, registrationSchema, unregister } from './registration';

// https://agilitycms.com/docs/developers/webhook-events-and-payloads
let envelopeSchema = z.object({
  state: z.string().min(1),
  instanceGuid: z.string().min(1),
  languageCode: z.string().min(1).optional(),
  referenceName: z.string().min(1).optional(),
  contentID: z.number().int().positive().optional(),
  contentVersionID: z.number().int().nonnegative().optional(),
  pageID: z.number().int().positive().optional(),
  pageVersionID: z.number().int().nonnegative().optional(),
  changeDateUTC: z.iso.datetime({ offset: true }).optional()
});
let eventSchema = envelopeSchema
  .extend({ deliveryId: z.string().min(1) })
  .refine(event => (event.contentID === undefined) !== (event.pageID === undefined));

let states = [
  ['Saved', 'content_saved', 'Content or Page Saved', 'content.saved'],
  ['Published', 'content_published', 'Content or Page Published', 'content.published'],
  ['Deleted', 'content_removed', 'Content or Page Removed', 'content.removed'],
  [
    'AwaitingApproval',
    'approval_requested',
    'Content Approval Requested',
    'content.awaiting_approval'
  ],
  ['Approved', 'content_approved', 'Content or Page Approved', 'content.approved'],
  ['Declined', 'content_declined', 'Content or Page Declined', 'content.declined']
] as const;

export let contentEvents = triggerGroup(spec, {
  key: 'content_events',
  name: 'Content and Page Events',
  description:
    'Watch saves, publications, removals, and approval changes in an Agility CMS instance.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: ctx => listTargets(ctx.auth, ctx.config.guid, ctx.input.pageToken),
      webhookRegister: ctx =>
        register(ctx.auth, ctx.config.guid, ctx.input, reason =>
          ctx.warn({ message: 'Agility CMS did not confirm webhook cleanup.', reason })
        ),
      webhookUnregister: ctx => unregister(ctx.auth, ctx.input.webhookRegistrationPayload)
    },
    process: async ctx => {
      let skip = (reason: string, status: number, headers?: Record<string, string>) => {
        let code = `agility_cms_webhook_${reason}`;
        if (status >= 400)
          ctx.warn({ message: 'Agility CMS webhook rejected.', reason: code, status });
        else ctx.info({ message: 'Agility CMS webhook ignored.', reason: code });
        return skipWebhook(code, { status, headers, body: '' });
      };
      let registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      let { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });

      // https://agilitycms.com/docs/developers/verifying-signed-webhooks
      let deliveryId = request.headers.get('webhook-id');
      let timestamp = request.headers.get('webhook-timestamp');
      let signatures = request.headers.get('webhook-signature');
      if (!deliveryId || !timestamp || !signatures) return skip('signature_missing', 401);
      if (
        !/^\d{1,15}$/.test(timestamp) ||
        Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300
      ) {
        return skip('timestamp_invalid', 401);
      }
      let raw = Buffer.from(await request.arrayBuffer());
      let signed = Buffer.concat([Buffer.from(`${deliveryId}.${timestamp}.`), raw]);
      let secret = Buffer.from(registration.data.signingSecret.slice(6), 'base64');
      let verified = signatures.split(' ').some(
        signature =>
          /^v1,[A-Za-z0-9+/]{43}=$/.test(signature) &&
          verifyHmacSignature({
            secret,
            payload: signed,
            digest: 'base64',
            prefix: 'v1,',
            signature
          })
      );
      if (!verified) {
        return skip('signature_invalid', 401);
      }

      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      let envelope = envelopeSchema.safeParse(json);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (
        envelope.data.instanceGuid.toLowerCase() !==
        registration.data.instanceGuid.toLowerCase()
      ) {
        return skip('target_mismatch', 403);
      }
      if (!states.some(([state]) => state === envelope.data.state)) {
        return skip('event_unsupported', 200);
      }
      if (
        envelope.data.state === 'Deleted' &&
        !envelope.data.contentID &&
        !envelope.data.pageID
      ) {
        return skip('not_content_or_page', 200);
      }
      let payload = eventSchema.safeParse({ ...envelope.data, deliveryId });
      if (!payload.success) return skip('resource_invalid', 400);
      return {
        // The verified registration determines routing for automatic webhooks.
        events: [{ payload: payload.data, idempotencyKey: deliveryId, matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

let outputSchema = z.object({
  instanceGuid: z.string(),
  state: z.string(),
  resourceType: z.enum(['content', 'page']),
  resourceId: z.number(),
  versionId: z.number().optional(),
  languageCode: z.string().optional(),
  referenceName: z.string().optional(),
  changedAt: z.string().optional()
});

export let contentTriggers = states.map(([state, key, name, type]) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description:
      state === 'Deleted'
        ? 'An item or page was deleted, unpublished, or reached its scheduled unpublish time.'
        : `An Agility CMS content item or page entered the ${state} state.`
  })
    .triggerGroup(contentEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['resourceType', 'resourceId', 'languageCode', 'referenceName'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.state === state;
    })
    .map(async ({ input }) => {
      let isPage = input.pageID !== undefined;
      return {
        type,
        id: input.deliveryId,
        output: {
          instanceGuid: input.instanceGuid,
          state,
          resourceType: isPage ? ('page' as const) : ('content' as const),
          resourceId: input.pageID ?? input.contentID!,
          versionId: isPage ? input.pageVersionID : input.contentVersionID,
          languageCode: input.languageCode,
          referenceName: input.referenceName,
          changedAt: input.changeDateUTC
        }
      };
    })
    .build()
);
