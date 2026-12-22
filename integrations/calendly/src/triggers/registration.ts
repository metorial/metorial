import { randomBytes } from 'node:crypto';
import {
  assertNewPageToken,
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateTriggerGroupWebhookAutoRegistrationParameters
} from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { calendlyServiceError } from '../lib/errors';
import { calendlyEvents, userUri } from './event-schemas';

type Auth = { token: string; userUri?: string; organizationUri?: string };
const targetSchema = z.object({
  userUri,
  organizationUri: z
    .string()
    .regex(/^https:\/\/api\.calendly\.com\/organizations\/[A-Za-z0-9_-]+$/)
});
const hookUri = z
  .string()
  .regex(/^https:\/\/api\.calendly\.com\/webhook_subscriptions\/[A-Za-z0-9_-]+$/);
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
export const calendlyRegistrationSchema = targetSchema.extend({
  hookUri,
  creator: userUri,
  signingKey: z.string().regex(/^[a-f0-9]{64}$/)
});
const hookSchema = z.object({
  uri: hookUri,
  callbackUrl: httpsUrl,
  state: z.literal('active'),
  events: z.array(z.string()),
  scope: z.literal('user'),
  organization: targetSchema.shape.organizationUri,
  user: userUri,
  creator: userUri
});
const subscriptionPageSchema = z.object({
  collection: z.array(z.object({ uri: hookUri })),
  pagination: z.object({ nextPageToken: z.string().min(1).max(2048).nullable() })
});
const targetIdentifier = (target: z.infer<typeof targetSchema>) =>
  JSON.stringify([target.organizationUri, target.userUri]);
const currentUser = async (client: Client) => {
  const account = await client.getCurrentUser();
  const target = parseWithServiceError(
    targetSchema,
    { userUri: account?.uri, organizationUri: account?.currentOrganization },
    'Calendly did not identify the current user and organization.'
  );
  return { target, name: account.name || target.userUri };
};

export const calendlyAutoRegistration: SlateTriggerGroupWebhookAutoRegistrationParameters<
  {},
  Auth
> = {
  webhookTargetList: async ctx => {
    if (ctx.input.pageToken !== null)
      throw calendlyServiceError('Invalid Calendly page token.');
    const { target, name } = await currentUser(new Client(ctx.auth));
    return {
      targets: [
        {
          webhookTargetIdentifier: targetIdentifier(target),
          webhookTargetPayload: target,
          metadata: target,
          name,
          targetOwnership: 'multi_user'
        }
      ],
      nextPageToken: null
    };
  },
  webhookRegister: async ctx => {
    const target = parseWithServiceError(
      targetSchema,
      ctx.input.webhookTargetPayload,
      'Invalid Calendly webhook target.'
    );
    const client = new Client(ctx.auth);
    if (
      ctx.input.webhookTargetIdentifier !== targetIdentifier(target) ||
      targetIdentifier((await currentUser(client)).target) !== targetIdentifier(target)
    ) {
      throw calendlyServiceError(
        'The Calendly user or organization no longer matches the webhook target.'
      );
    }
    const url = parseWithServiceError(
      httpsUrl,
      ctx.input.webhookUrl,
      'Calendly requires an HTTPS webhook URL.'
    );
    const signingKey = randomBytes(32).toString('hex');
    const hook = await client.createWebhookSubscription({
      ...target,
      url,
      scope: 'user',
      events: [...calendlyEvents],
      signingKey
    });
    const result = hookSchema.safeParse(hook);
    if (
      !result.success ||
      result.data.callbackUrl !== url ||
      result.data.organization !== target.organizationUri ||
      result.data.user !== target.userUri ||
      result.data.creator !== target.userUri ||
      result.data.events.length !== calendlyEvents.length ||
      !calendlyEvents.every(event => result.data.events.includes(event))
    ) {
      const created = hookUri.safeParse(hook?.uri);
      if (created.success) {
        try {
          await client.deleteWebhookSubscription(created.data);
        } catch {
          ctx.warn({ message: 'calendly_webhook_registration_rollback_failed' });
        }
      } else {
        ctx.warn({ message: 'calendly_webhook_registration_id_unavailable' });
      }
      throw calendlyServiceError(
        'Calendly did not confirm the requested webhook configuration.'
      );
    }
    return {
      webhookRegistrationIdentifier: result.data.uri,
      webhookRegistrationPayload: {
        ...target,
        hookUri: result.data.uri,
        creator: result.data.creator,
        signingKey
      }
    };
  },
  webhookUnregister: async ctx => {
    const saved = parseWithServiceError(
      calendlyRegistrationSchema,
      ctx.input.webhookRegistrationPayload,
      'Invalid saved Calendly webhook.'
    );
    const client = new Client(ctx.auth);
    if (
      saved.creator !== saved.userUri ||
      targetIdentifier((await currentUser(client)).target) !== targetIdentifier(saved)
    ) {
      throw calendlyServiceError(
        'The saved webhook belongs to a different Calendly user or organization.'
      );
    }
    try {
      await client.deleteWebhookSubscription(saved.hookUri);
    } catch (error) {
      if (getUpstreamErrorStatus(error) !== 404) throw error;
      const seen = new Set<string>();
      let pageToken: string | undefined;
      for (let page = 0; page < 10; page++) {
        const { collection, pagination } = parseWithServiceError(
          subscriptionPageSchema,
          await client.listWebhookSubscriptions({
            organizationUri: saved.organizationUri,
            userUri: saved.userUri,
            scope: 'user',
            count: 100,
            pageToken
          }),
          'Calendly could not confirm removal of the webhook.'
        );
        if (collection.some(hook => hook.uri === saved.hookUri)) throw error;
        if (pagination.nextPageToken === null) return;
        assertNewPageToken(seen, pagination.nextPageToken, () =>
          calendlyServiceError('Calendly returned a repeated webhook subscription page.')
        );
        pageToken = pagination.nextPageToken;
      }
      ctx.warn({ message: 'calendly_webhook_cleanup_page_limit' });
      throw error;
    }
  }
};
