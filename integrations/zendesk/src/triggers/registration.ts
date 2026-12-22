import {
  assertNewPageToken,
  getUpstreamErrorStatus,
  type SlateWebhookRegisterHandler,
  type SlateWebhookTargetListHandler,
  type SlateWebhookUnregisterHandler
} from '@slates/provider';
import { z } from 'zod';
import { canManageZendeskWebhooks, zendeskWebhookCredentialMessage } from '../auth';
import { ZendeskClient, type ZendeskClientConfig } from '../lib/client';
import { zendeskServiceError } from '../lib/errors';

export let ticketTopics = {
  created: 'zen:event-type:ticket.created',
  statusChanged: 'zen:event-type:ticket.status_changed',
  commentAdded: 'zen:event-type:ticket.comment_added'
} as const;
let subscriptions = Object.values(ticketTopics);
let subdomainSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
let targetSchema = z.object({ subdomain: subdomainSchema });
let webhookId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
let secret = z.string().min(1).max(1024);
export let registrationSchema = targetSchema.extend({ webhookId, signingSecret: secret });
let webhookSchema = z.object({
  id: webhookId,
  endpoint: z.string(),
  http_method: z.literal('POST'),
  request_format: z.literal('json'),
  status: z.literal('active'),
  subscriptions: z.array(z.string())
});
let listPageSchema = z.object({
  webhooks: z.array(z.object({ id: webhookId })),
  meta: z.object({
    has_more: z.boolean(),
    after_cursor: z.string().min(1).max(4096).nullish()
  })
});
let protocolUrl = z
  .string()
  .url()
  .refine(value => {
    if (!URL.canParse(value)) return false;
    let url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  });

type Config = { subdomain: string };
type Auth = Pick<ZendeskClientConfig, 'token' | 'tokenType'> & {
  subdomain?: string;
  webhookOAuthScopes?: string[];
};
let connection = (ctx: { auth: Auth; config: Config }) => {
  if (
    ctx.auth.tokenType !== 'basic' &&
    (ctx.auth.tokenType !== 'bearer' || !canManageZendeskWebhooks(ctx.auth.webhookOAuthScopes))
  ) {
    throw zendeskServiceError(zendeskWebhookCredentialMessage);
  }
  // Existing connections stored the subdomain in config before it was saved on the credential.
  let subdomain = subdomainSchema.safeParse(
    (ctx.auth.subdomain ?? ctx.config.subdomain)?.toLowerCase()
  );
  if (!subdomain.success)
    throw zendeskServiceError('The Zendesk account subdomain is invalid.');
  return {
    subdomain: subdomain.data,
    client: new ZendeskClient({
      token: ctx.auth.token,
      tokenType: ctx.auth.tokenType,
      subdomain: subdomain.data
    })
  };
};
let targetId = (subdomain: string) => `${subdomain}.zendesk.com`;
let isAdmin = async (client: ZendeskClient) => {
  let user: unknown = await client.getCurrentUser();
  let parsed = z.object({ role: z.string().min(1) }).safeParse(user);
  if (!parsed.success)
    throw zendeskServiceError('Zendesk did not return the current user role.');
  return parsed.data.role === 'admin';
};
let listPage = async (client: ZendeskClient, size: number, after?: string) => {
  let result: unknown = await client.listWebhooks({ size, after });
  let page = listPageSchema.safeParse(result);
  if (!page.success || (page.data.meta.has_more && !page.data.meta.after_cursor)) {
    throw zendeskServiceError('Zendesk returned an invalid webhook list page.');
  }
  return page.data;
};

let removeHook = async (
  client: ZendeskClient,
  id: string,
  warn: (message: string) => void
) => {
  try {
    await client.deleteWebhook(id);
    return;
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    // DELETE 404 is ambiguous. Verify absence through a complete authorized listing.
    let tokens = new Set<string>();
    let cursor: string | undefined;
    for (let index = 0; index < 10; index++) {
      let page = await listPage(client, 100, cursor);
      if (page.webhooks.some(hook => hook.id === id)) throw error;
      if (!page.meta.has_more) return;
      cursor = page.meta.after_cursor ?? undefined;
      assertNewPageToken(tokens, cursor, () =>
        zendeskServiceError('Zendesk repeated a webhook cursor while confirming deletion.')
      );
    }
    warn('zendesk_webhook_cleanup_page_limit');
    throw zendeskServiceError(
      'Could not confirm webhook removal within the Zendesk listing limit.'
    );
  }
};

export let webhookTargetList: SlateWebhookTargetListHandler<Config, Auth> = async ctx => {
  if (ctx.input.pageToken != null) {
    throw zendeskServiceError('Zendesk account discovery does not accept a page token.');
  }
  let { client, subdomain } = connection(ctx);
  let empty = { targets: [], nextPageToken: null };
  try {
    if (!(await isAdmin(client))) {
      ctx.warn('zendesk_webhook_requires_administrator');
      return empty;
    }
    await listPage(client, 1);
  } catch (error) {
    let status = getUpstreamErrorStatus(error);
    if (status === 403 || status === 404) {
      ctx.warn('zendesk_webhook_account_access_denied');
      return empty;
    }
    throw error;
  }
  let host = targetId(subdomain);
  return {
    targets: [
      {
        webhookTargetIdentifier: host,
        name: host,
        metadata: { subdomain },
        webhookTargetPayload: { subdomain },
        targetOwnership: 'multi_user'
      }
    ],
    nextPageToken: null
  };
};

export let webhookRegister: SlateWebhookRegisterHandler<Config, Auth> = async ctx => {
  let { client, subdomain } = connection(ctx);
  let target = targetSchema.safeParse(ctx.input.webhookTargetPayload);
  if (
    !target.success ||
    target.data.subdomain !== subdomain ||
    targetId(subdomain) !== ctx.input.webhookTargetIdentifier
  ) {
    throw zendeskServiceError(
      'The webhook target does not match the connected Zendesk account.'
    );
  }
  let endpoint = protocolUrl.safeParse(ctx.input.webhookUrl);
  if (!endpoint.success) throw zendeskServiceError('Zendesk requires an HTTPS webhook URL.');
  if (!(await isAdmin(client))) {
    throw zendeskServiceError(zendeskWebhookCredentialMessage);
  }
  let result: unknown = await client.createWebhook({
    name: 'Ticket event notifications',
    endpoint: endpoint.data,
    subscriptions,
    status: 'active',
    http_method: 'POST',
    request_format: 'json'
  });
  let createdId = z.object({ id: webhookId }).safeParse(result);
  if (!createdId.success) {
    throw zendeskServiceError('Zendesk did not return the created webhook ID.');
  }
  let id = createdId.data.id;
  try {
    let created = webhookSchema.safeParse(result);
    if (
      !created.success ||
      created.data.endpoint !== endpoint.data ||
      created.data.subscriptions.length !== subscriptions.length ||
      !subscriptions.every(topic => created.data.subscriptions.includes(topic))
    ) {
      throw zendeskServiceError('Zendesk returned an unexpected webhook configuration.');
    }
    let signingSecret: unknown = await client.getWebhookSigningSecret(id);
    let parsed = z.object({ algorithm: z.literal('SHA256'), secret }).safeParse(signingSecret);
    if (!parsed.success)
      throw zendeskServiceError('Zendesk did not return a valid webhook signing secret.');
    return {
      webhookRegistrationIdentifier: id,
      webhookRegistrationPayload: {
        subdomain,
        webhookId: id,
        signingSecret: parsed.data.secret
      }
    };
  } catch (error) {
    await removeHook(client, id, message => ctx.warn(message));
    throw error;
  }
};

export let webhookUnregister: SlateWebhookUnregisterHandler<Config, Auth> = async ctx => {
  let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
  if (!saved.success) throw zendeskServiceError('The saved Zendesk webhook is invalid.');
  let { client, subdomain } = connection(ctx);
  if (saved.data.subdomain !== subdomain || !(await isAdmin(client))) {
    throw zendeskServiceError(
      'Use a Zendesk administrator connection for the webhook account.'
    );
  }
  await removeHook(client, saved.data.webhookId, message => ctx.warn(message));
};
