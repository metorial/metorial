import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateWebhookRegisterHandler,
  type SlateWebhookTargetListHandler,
  type SlateWebhookUnregisterHandler
} from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { registrationSchema, uuid } from './event-schemas';

let includes = ['api:build', 'api:release'];
let initialRange = 'id ..; max=1000;';
let pageBudget = 5;
let rangeSchema = z
  .string()
  .max(160)
  .regex(/^id [ -~]+$/);
let pageSchema = z.object({
  range: rangeSchema,
  page: z.number().int().min(2).max(pageBudget)
});
let appSchema = z.object({ id: uuid, name: z.string().min(1) });
let targetSchema = z.object({ appId: uuid });
let hookSchema = z.object({ id: uuid });

export let listTargets: SlateWebhookTargetListHandler<{}, { token: string }> = async ctx => {
  let token =
    ctx.input.pageToken === null
      ? { range: initialRange, page: 1 }
      : parseWithServiceError(
          pageSchema,
          ctx.input.pageToken,
          'Invalid Heroku app page token.'
        );
  let client = new Client(ctx.auth);
  let response = await client.listWebhookAppsPage(token.range);
  let apps = parseWithServiceError(
    z.array(appSchema),
    response.apps,
    'Invalid Heroku app list.'
  );
  let targets = [...new Map(apps.map(app => [app.id, app])).values()].map(app => ({
    webhookTargetIdentifier: app.id,
    webhookTargetPayload: { appId: app.id },
    name: app.name,
    metadata: { appId: app.id },
    targetOwnership: 'multi_user' as const
  }));
  // App listing does not expose the connection's webhook write permissions.
  // Avoid probing every app on each scan; creation is the authoritative access check.
  if (!response.partial && !response.nextRange) return { targets, nextPageToken: null };
  let range = parseWithServiceError(
    rangeSchema,
    response.nextRange,
    'Invalid Heroku Next-Range header.'
  );
  if (range === token.range) throw createApiServiceError('Heroku repeated the app range.');
  if (token.page === pageBudget) {
    ctx.warn({
      reason: 'heroku_webhook_app_page_limit',
      message: 'Heroku app discovery reached its page limit.'
    });
    return { targets, nextPageToken: null, isPartial: true };
  }
  return { targets, nextPageToken: { range, page: token.page + 1 } };
};

export let register: SlateWebhookRegisterHandler<{}, { token: string }> = async ctx => {
  let { appId } = parseWithServiceError(
    targetSchema,
    ctx.input.webhookTargetPayload,
    'Invalid Heroku app target.'
  );
  let url = parseWithServiceError(
    z.url({ protocol: /^https$/ }).refine(value => {
      let uri = new URL(value);
      return !uri.username && !uri.password && !uri.hash;
    }),
    ctx.input.webhookUrl,
    'Heroku requires an HTTPS callback URL without credentials or a fragment.'
  );
  let client = new Client(ctx.auth);
  if (
    appId !== ctx.input.webhookTargetIdentifier ||
    (await client.getApp(appId)).appId !== appId
  ) {
    throw createApiServiceError(
      'The selected Heroku app no longer matches the subscription target.'
    );
  }
  let secret = randomBytes(32).toString('hex');
  let hook = await client.createWebhook(appId, {
    include: includes,
    level: 'sync',
    url,
    secret
  });
  let webhookId = parseWithServiceError(
    uuid,
    hook.webhookId,
    'Heroku did not return a valid webhook ID.'
  );
  if (
    hook.appId !== appId ||
    hook.level !== 'sync' ||
    hook.url !== url ||
    !Array.isArray(hook.include) ||
    hook.include.length !== includes.length ||
    !includes.every(include => hook.include.includes(include))
  ) {
    await client.deleteWebhook(appId, webhookId);
    throw createApiServiceError('Heroku did not create the requested webhook configuration.');
  }
  return {
    webhookRegistrationIdentifier: webhookId,
    webhookRegistrationPayload: { appId, webhookId, secret }
  };
};

export let unregister: SlateWebhookUnregisterHandler<{}, { token: string }> = async ctx => {
  let { appId, webhookId } = parseWithServiceError(
    registrationSchema,
    ctx.input.webhookRegistrationPayload,
    'Invalid saved Heroku webhook.'
  );
  let client = new Client(ctx.auth);
  if ((await client.getApp(appId)).appId !== appId) {
    throw createApiServiceError('The saved Heroku app is not accessible.');
  }
  try {
    await client.deleteWebhook(appId, webhookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    let response = await client.listAppWebhookIdentities(appId);
    let hooks = parseWithServiceError(
      z.array(hookSchema),
      response.hooks,
      'Invalid Heroku webhook list.'
    );
    if (response.partial || hooks.some(hook => hook.id === webhookId)) throw error;
  }
};
