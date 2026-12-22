import {
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { objectId } from '../lib/schemas';
import { spec } from '../spec';

const names = {
  post_published: 'Post Published',
  post_updated: 'Post Updated',
  post_deleted: 'Post Deleted'
};
const postEvent = z.enum(['post_published', 'post_updated', 'post_deleted']);
const saved = z.object({
  publicationId: objectId.describe('Publication ID from List Publications.'),
  secret: z
    .string()
    .min(16)
    .max(512)
    .regex(/^whsec_[A-Za-z0-9_+/=-]+$/)
    .describe('Signing secret from the Hashnode Edit Webhook screen.')
});
const identity = z.object({ id: objectId });
const envelope = z.object({
  metadata: z.object({ uuid: z.uuid() }),
  data: z.object({ eventType: z.string().min(1), publication: identity })
});
const input = envelope.extend({
  data: envelope.shape.data.extend({ eventType: postEvent, post: identity.passthrough() })
});
const output = z.object({
  publicationId: objectId,
  postId: objectId,
  post: identity.passthrough()
});
const matcher = (publicationId: string) => ({ publicationId: publicationId.toLowerCase() });
const invalid = (message: string) =>
  createApiServiceError(message, { reason: 'hashnode_webhook_setup' });

export const posts = triggerGroup(spec, {
  key: 'posts',
  name: 'Post Events',
  eventSchema: input
})
  .webhook({
    manualRegistration: {
      userConfigSchema: saved,
      fullConfigSchema: saved,
      async setup(ctx) {
        return {
          webhookSetupDocument: [
            '1. In the owned Hashnode Pro publication, open Blog Dashboard → Webhooks. Create a webhook with a temporary HTTPS URL you control. Select Post Published, Post Updated, and Post Deleted.',
            '2. Open Edit Webhook and copy its signing secret. Enter that secret and the publication ID from List Publications here and complete setup.',
            `3. Only after completing setup, replace the temporary URL with \`${ctx.input.webhookUrl}\`. The callback rejects requests before setup completes. Save the new URL before testing. Hashnode test deliveries use sample data.`
          ].join('\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish(ctx) {
        const parsed = saved.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!parsed.success)
          throw invalid(
            'Enter the Hashnode publication ID and signing secret from Edit Webhook.'
          );
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    async process(ctx) {
      const { request } = ctx.input;
      const credentials = saved.safeParse(ctx.input.webhookRegistrationPayload);
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`hashnode_webhook_${reason}`);
        return skipWebhook(`hashnode_webhook_${reason}`, { status, headers, body: '' });
      };
      if (!credentials.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { allow: 'POST' });
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_unreadable', 400);
      }
      const header = request.headers.get('x-hashnode-signature');
      if (!header) return skip('signature_missing', 401);
      const signature = /^t=(\d{13}),\s*v1=([a-f0-9]{64})$/.exec(header);
      if (!signature) return skip('signature_invalid', 401);
      const [, timestamp, digest] = signature;
      if (Math.abs(Date.now() - Number(timestamp)) > 30_000)
        return skip('timestamp_expired', 401);
      if (
        !verifyHmacSignature({
          secret: credentials.data.secret,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`), raw]),
          digest: 'hex',
          signature: digest!
        })
      )
        return skip('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const delivery = envelope.safeParse(body);
      if (!delivery.success) return skip('envelope_invalid', 400);
      if (
        delivery.data.data.publication.id.toLowerCase() !==
        credentials.data.publicationId.toLowerCase()
      )
        return skip('publication_mismatch', 403);
      if (!postEvent.safeParse(delivery.data.data.eventType).success)
        return skip('event_unsupported', 200);
      const parsed = input.safeParse(body);
      if (!parsed.success) return skip('post_invalid', 400);
      return {
        events: [
          {
            payload: parsed.data,
            matchers: [matcher(parsed.data.data.publication.id)],
            idempotencyKey: parsed.data.metadata.uuid
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const client = new Client(ctx.auth);
    const publications = new Set<string>();
    const cursors = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const current = await client.listPublications({ first: 100, after });
      for (const publication of current.publications)
        publications.add(publication.id.toLowerCase());
      if (!current.pageInfo.hasNextPage) return [...publications].map(matcher);
      after = current.pageInfo.endCursor ?? undefined;
      if (!after || cursors.has(after))
        throw invalid('Hashnode returned an invalid publication cursor.');
      cursors.add(after);
    }
    throw invalid('Hashnode publication routing exceeded its discovery limit.');
  })
  .build();

export const postTriggers = postEvent.options.map(event =>
  SlateTrigger.create(spec, { key: event, name: names[event] })
    .triggerGroup(posts)
    .input(input)
    .output(output)
    .eventAttributes(['publicationId', 'postId'])
    .matches(payload => input.safeParse(payload).data?.data.eventType === event)
    .map(async ({ input }) => ({
      type: event.replace('_', '.'),
      id: input.metadata.uuid,
      output: {
        publicationId: input.data.publication.id,
        postId: input.data.post.id,
        post: input.data.post
      }
    }))
    .build()
);
