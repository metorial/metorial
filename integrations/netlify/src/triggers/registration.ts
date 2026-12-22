import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateWebhookRegisterHandler,
  type SlateWebhookTargetListHandler,
  type SlateWebhookUnregisterHandler,
  timingSafeStringEqual
} from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';

export let events = ['deploy_created', 'deploy_failed'] as const;
type DeployEvent = (typeof events)[number];
export let siteIdSchema = z.guid();
let hookIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
let hookIdentitySchema = z.looseObject({ id: hookIdSchema });
let siteHookSchema = hookIdentitySchema.extend({ site_id: siteIdSchema });
let urlHookSchema = siteHookSchema.extend({
  type: z.literal('url'),
  event: z.enum(events),
  data: z.object({ url: z.string(), signature_secret: z.unknown().optional() }),
  disabled: z.boolean().optional()
});
let targetSchema = z.object({ siteId: siteIdSchema });
let hookSchema = z.object({
  hookId: hookIdSchema,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
export let registrationSchema = targetSchema
  .extend({
    hooks: z.object({ deploy_created: hookSchema, deploy_failed: hookSchema })
  })
  .refine(
    ({ hooks }) =>
      hooks.deploy_created.hookId !== hooks.deploy_failed.hookId &&
      hooks.deploy_created.secret !== hooks.deploy_failed.secret
  );
let siteSchema = z.object({ id: siteIdSchema, name: z.string().min(1) });
let hookTypesSchema = z.array(z.object({ name: z.string(), events: z.array(z.string()) }));
let pageBudget = 10;

export let listTargets: SlateWebhookTargetListHandler<{}, { token: string }> = async ctx => {
  let page =
    ctx.input.pageToken === null
      ? 1
      : parseWithServiceError(
          z.number().int().min(2).max(pageBudget),
          ctx.input.pageToken,
          'Invalid Netlify site page token.'
        );
  let client = new Client(ctx.auth);
  let { sites, hasNext } = await client.listWebhookSitesPage(page);
  let found = parseWithServiceError(
    z.array(siteSchema),
    sites,
    'Netlify returned an invalid site list.'
  );
  let targets = [...new Map(found.map(site => [site.id, site])).values()].map(site => ({
    webhookTargetIdentifier: site.id,
    webhookTargetPayload: { siteId: site.id },
    name: site.name,
    metadata: { siteId: site.id },
    targetOwnership: 'multi_user' as const
  }));
  if (hasNext && page === pageBudget) {
    ctx.warn({
      reason: 'netlify_webhook_site_page_limit',
      message: 'Netlify site discovery reached its page limit.'
    });
    return { targets, nextPageToken: null, isPartial: true };
  }
  // Listing sites does not establish permission to create hooks. Registration checks
  // site capabilities and creation itself without a per-site discovery fanout.
  return { targets, nextPageToken: hasNext ? page + 1 : null };
};

let listSiteHooks = async (client: Client, siteId: string) => {
  let hooks = new Map<string, z.infer<typeof hookIdentitySchema>>();
  for (let page = 1; page <= pageBudget; page++) {
    let response = await client.listSiteHookIdentities(siteId, page);
    for (let hook of parseWithServiceError(
      z.array(hookIdentitySchema),
      response.hooks,
      'Netlify returned an invalid outgoing hook list.'
    )) {
      hooks.set(hook.id, hook);
    }
    if (!response.partial) return hooks;
  }
  throw createApiServiceError(
    'The complete Netlify outgoing hook list could not be verified.',
    {
      reason: 'netlify_webhook_hook_page_limit'
    }
  );
};

let removeHook = async (client: Client, siteId: string, hookId: string) => {
  try {
    await client.deleteHook(hookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    if ((await listSiteHooks(client, siteId)).has(hookId)) throw error;
  }
};

export let register: SlateWebhookRegisterHandler<{}, { token: string }> = async ctx => {
  let { siteId } = parseWithServiceError(
    targetSchema,
    ctx.input.webhookTargetPayload,
    'Invalid Netlify site target.'
  );
  let url = parseWithServiceError(
    z.url({ protocol: /^https$/ }).refine(value => {
      let uri = new URL(value);
      return !uri.username && !uri.password && !uri.hash;
    }),
    ctx.input.webhookUrl,
    'Netlify requires an HTTPS callback URL without credentials or a fragment.'
  );
  let client = new Client(ctx.auth);
  if (
    ctx.input.webhookTargetIdentifier !== siteId ||
    (await client.getSite(siteId))?.id !== siteId
  ) {
    throw createApiServiceError(
      'The selected Netlify site no longer matches the subscription target.'
    );
  }
  let available = parseWithServiceError(
    hookTypesSchema,
    await client.listHookTypes(siteId),
    'Netlify returned invalid outgoing hook types.'
  );
  if (
    !available.some(
      type => type.name === 'url' && events.every(event => type.events.includes(event))
    )
  ) {
    throw createApiServiceError(
      'The Netlify site does not support both deploy notification types.'
    );
  }

  let before = await listSiteHooks(client, siteId);
  let created = new Set<string>();
  let reconcile = async (event: DeployEvent, secret: string) => {
    try {
      let candidates: z.infer<typeof urlHookSchema>[] = [];
      for (let hook of (await listSiteHooks(client, siteId)).values()) {
        if (before.has(hook.id) || created.has(hook.id)) continue;
        let parsed = urlHookSchema.safeParse(hook);
        if (
          parsed.success &&
          parsed.data.site_id === siteId &&
          parsed.data.event === event &&
          parsed.data.data.url === url
        ) {
          candidates.push(parsed.data);
        }
      }
      let proven = candidates.filter(
        hook =>
          typeof hook.data.signature_secret === 'string' &&
          timingSafeStringEqual(secret, hook.data.signature_secret)
      );
      let [verified] = proven;
      let [candidate] = candidates;
      if (proven.length === 1 && verified) {
        created.add(verified.id);
        if (!verified.disabled) return { hookId: verified.id, secret };
      } else if (
        candidates.length === 1 &&
        candidate &&
        candidate.data.signature_secret == null
      ) {
        // The callback URL is specific to this registration. A single exact new
        // hook with a hidden secret can be rolled back, but cannot be adopted.
        created.add(candidate.id);
      } else {
        ctx.warn({
          reason: 'netlify_webhook_create_unconfirmed',
          message: 'Could not identify a unique new outgoing hook after an uncertain create.'
        });
      }
    } catch {
      ctx.warn({
        reason: 'netlify_webhook_create_unconfirmed',
        message: 'Could not verify the outgoing hook list after an uncertain create.'
      });
    }
  };
  let create = async (event: DeployEvent) => {
    let secret = randomBytes(32).toString('hex');
    let response: unknown;
    try {
      response = await client.createHook({
        site_id: siteId,
        type: 'url',
        event,
        data: { url, signature_secret: secret }
      });
    } catch (error) {
      let status = getUpstreamErrorStatus(error);
      if (status === undefined || status === 408 || status >= 500) {
        let recovered = await reconcile(event, secret);
        if (recovered) return recovered;
      }
      throw error;
    }
    let identity = siteHookSchema.safeParse(response);
    if (
      !identity.success ||
      identity.data.site_id !== siteId ||
      before.has(identity.data.id) ||
      created.has(identity.data.id)
    ) {
      let recovered = await reconcile(event, secret);
      if (recovered) return recovered;
      throw createApiServiceError(
        'Netlify did not identify a new outgoing hook for the selected site.'
      );
    }
    let hookId = identity.data.id;
    created.add(hookId);
    let hook = urlHookSchema.safeParse(response);
    if (
      !hook.success ||
      hook.data.event !== event ||
      hook.data.data.url !== url ||
      hook.data.disabled
    ) {
      throw createApiServiceError(
        'Netlify did not create the requested outgoing hook configuration.'
      );
    }
    return { hookId, secret };
  };
  try {
    let ready = await create('deploy_created');
    let failed = await create('deploy_failed');
    return {
      webhookRegistrationIdentifier: ready.hookId,
      webhookRegistrationPayload: {
        siteId,
        hooks: { deploy_created: ready, deploy_failed: failed }
      }
    };
  } catch (error) {
    let results = await Promise.allSettled(
      [...created].map(id => removeHook(client, siteId, id))
    );
    if (results.some(result => result.status === 'rejected')) {
      ctx.warn({
        reason: 'netlify_webhook_rollback_failed',
        message: 'Could not remove every outgoing hook created during registration.'
      });
    }
    throw error;
  }
};

export let unregister: SlateWebhookUnregisterHandler<{}, { token: string }> = async ctx => {
  let { siteId, hooks } = parseWithServiceError(
    registrationSchema,
    ctx.input.webhookRegistrationPayload,
    'Invalid saved Netlify webhook.'
  );
  let client = new Client(ctx.auth);
  if ((await client.getSite(siteId))?.id !== siteId)
    throw createApiServiceError('The saved Netlify site is not accessible.');
  let results = await Promise.allSettled(
    events.map(event => removeHook(client, siteId, hooks[event].hookId))
  );
  let failure = results.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
};
