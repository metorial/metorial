import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateTriggerGroupWebhookAutoRegistrationParameters
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { airtableServiceError } from '../lib/errors';
import { baseId, webhookId } from './event-schemas';

export type AirtableWebhookAuth = { token: string; webhookClientId?: string };
const maxPages = 5;
const pageOffset = z
  .string()
  .regex(/^[A-Za-z0-9_/-]+$/)
  .max(2048);
const userId = z.string().regex(/^usr[A-Za-z0-9]{14}$/);
const target = z.object({
  baseId,
  webhookClientId: z.string().min(1).optional(),
  webhookPatUserId: userId.optional()
});
type Target = z.output<typeof target>;
const targetIdentifier = (target: Target) =>
  target.webhookClientId
    ? JSON.stringify(['oauth', target.webhookClientId, target.baseId])
    : target.baseId;
const currentUserSchema = z.object({
  id: userId,
  scopes: z.array(z.string()).optional()
});
const requiredScopes = ['data.records:read', 'schema.bases:read', 'webhook:manage'];
const currentUser = async (client: Client) =>
  parseWithServiceError(
    currentUserSchema,
    await client.getCurrentUser(),
    'Airtable did not identify the credential for webhook access.'
  );
const eligibleNamespace = async (
  client: Client,
  auth: AirtableWebhookAuth
): Promise<Omit<Target, 'baseId'>> => {
  const { id, scopes } = await currentUser(client);
  if (auth.webhookClientId || scopes !== undefined) {
    if (!auth.webhookClientId) {
      throw airtableServiceError(
        'Reconnect Airtable OAuth to identify the app for webhook access.'
      );
    }
    if (!scopes || !requiredScopes.every(scope => scopes.includes(scope))) {
      throw airtableServiceError(
        'The Airtable OAuth token lacks the scope required to read records, discover bases, or manage webhooks.'
      );
    }
    return { webhookClientId: auth.webhookClientId };
  }
  // Airtable returns scopes only for OAuth access tokens. PATs act as the current user.
  return { webhookPatUserId: id };
};
const sameNamespace = (left: Omit<Target, 'baseId'>, right: Omit<Target, 'baseId'>) =>
  left.webhookClientId === right.webhookClientId &&
  left.webhookPatUserId === right.webhookPatUserId;
const assertSavedNamespace = async (
  client: Client,
  auth: AirtableWebhookAuth,
  saved: Target
) => {
  if (saved.webhookClientId) {
    if (auth.webhookClientId !== saved.webhookClientId) {
      throw airtableServiceError(
        'The saved Airtable webhook belongs to a different OAuth app.'
      );
    }
    return true;
  }
  if (saved.webhookPatUserId) {
    const identity = await currentUser(client);
    if (
      auth.webhookClientId ||
      identity.scopes !== undefined ||
      identity.id !== saved.webhookPatUserId
    ) {
      throw airtableServiceError(
        'The saved Airtable webhook belongs to a different personal access token user.'
      );
    }
    return true;
  }
  // Older registrations have no verified namespace; a filtered list cannot confirm absence.
  return false;
};
const basePageSchema = z.object({
  bases: z
    .array(z.object({ id: baseId, name: z.string(), permissionLevel: z.string() }))
    .max(1000),
  offset: pageOffset.nullish()
});
const pageSchema = z.object({
  page: z.number().int().min(2).max(maxPages),
  offset: pageOffset
});
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const macSecret = z
  .string()
  .min(4)
  .max(256)
  .refine(value => {
    const key = Buffer.from(value, 'base64');
    return key.length > 0 && key.toString('base64') === value;
  });
const expiration = z.object({ expirationTime: z.iso.datetime({ offset: true }) });
export const airtableRegistrationSchema = target
  .extend({ webhookId, macSecretBase64: macSecret, webhookUrl: httpsUrl })
  .refine(saved => !(saved.webhookClientId && saved.webhookPatUserId));
const webhookInfoSchema = z.object({
  id: webhookId,
  notificationUrl: z.string().nullable(),
  areNotificationsEnabled: z.boolean(),
  isHookEnabled: z.boolean(),
  specification: z.object({
    options: z
      .object({
        filters: z.object({ dataTypes: z.tuple([z.literal('tableData')]) }).passthrough()
      })
      .passthrough()
  })
});
const hookIdentityListSchema = z.object({ webhooks: z.array(z.object({ id: webhookId })) });
const settings = { options: { filters: { dataTypes: ['tableData'] } } };
const renewalTimes = (value: unknown) => {
  const { expirationTime } = parseWithServiceError(
    expiration,
    value,
    'Airtable did not return a webhook expiration time.'
  );
  const expiresAt = new Date(expirationTime);
  const renewAfter = new Date(expiresAt.getTime() - 2 * 24 * 60 * 60 * 1000);
  if (renewAfter.getTime() <= Date.now()) {
    throw airtableServiceError(
      'Airtable returned a webhook expiration time too soon for renewal.'
    );
  }
  return { expiresAt: expiresAt.toISOString(), renewAfter: renewAfter.toISOString() };
};
const confirmSettings = async (
  client: Client,
  saved: z.infer<typeof airtableRegistrationSchema>
) => {
  const hooks = await client.listWebhooks();
  const hook = webhookInfoSchema.safeParse(
    hooks?.webhooks?.find(hook => hook.id === saved.webhookId)
  );
  if (
    !hook.success ||
    hook.data.notificationUrl !== saved.webhookUrl ||
    Object.keys(hook.data.specification.options.filters).some(key => key !== 'dataTypes') ||
    Object.keys(hook.data.specification.options).some(key => key !== 'filters')
  ) {
    throw airtableServiceError(
      'Airtable did not confirm the requested webhook configuration.'
    );
  }
  if (!hook.data.isHookEnabled) {
    throw airtableServiceError(
      'Airtable disabled this webhook. Recreate the record-event subscription for this base.'
    );
  }
  return hook.data.areNotificationsEnabled;
};

export const airtableAutoRegistration: SlateTriggerGroupWebhookAutoRegistrationParameters<
  {},
  AirtableWebhookAuth
> = {
  webhookTargetList: async ctx => {
    const page =
      ctx.input.pageToken === null
        ? { page: 1, offset: undefined }
        : parseWithServiceError(
            pageSchema,
            ctx.input.pageToken,
            'Invalid Airtable page token.'
          );
    const client = new Client(ctx.auth);
    const namespace = await eligibleNamespace(client, ctx.auth);
    const result = parseWithServiceError(
      basePageSchema,
      await client.listBases({ offset: page.offset }),
      'Airtable returned an invalid bases page.'
    );
    if (result.offset && result.offset === page.offset) {
      throw airtableServiceError('Airtable returned a repeated base page.');
    }
    const eligible = result.bases.filter(base => base.permissionLevel === 'create');
    const targets = [...new Map(eligible.map(base => [base.id, base])).values()].map(base => {
      const details = { ...namespace, baseId: base.id };
      return {
        webhookTargetIdentifier: targetIdentifier(details),
        webhookTargetPayload: details,
        name: base.name || base.id,
        metadata: { baseId: base.id },
        // Airtable's two-webhook limit is per OAuth app and base. Sharing is tenant-scoped
        // and only connections with the required scopes and base access discover the target.
        targetOwnership: namespace.webhookClientId
          ? ('multi_user' as const)
          : ('single_user' as const)
      };
    });
    const isPartial = Boolean(result.offset) && page.page === maxPages;
    if (isPartial) ctx.warn({ message: 'airtable_webhook_discovery_page_limit' });
    return {
      targets,
      nextPageToken:
        result.offset && !isPartial ? { page: page.page + 1, offset: result.offset } : null,
      isPartial
    };
  },
  webhookRegister: async ctx => {
    const details = parseWithServiceError(
      target,
      ctx.input.webhookTargetPayload,
      'Invalid Airtable webhook target.'
    );
    const webhookUrl = parseWithServiceError(
      httpsUrl,
      ctx.input.webhookUrl,
      'Airtable requires an HTTPS webhook URL.'
    );
    const client = new Client({ ...ctx.auth, baseId: details.baseId });
    if (
      targetIdentifier(details) !== ctx.input.webhookTargetIdentifier ||
      !sameNamespace(details, await eligibleNamespace(client, ctx.auth))
    ) {
      throw airtableServiceError(
        'The Airtable base or credential does not match the webhook target.'
      );
    }
    const created = await client.createWebhook(webhookUrl, settings);
    try {
      const saved = parseWithServiceError(
        airtableRegistrationSchema,
        {
          ...details,
          webhookUrl,
          webhookId: created?.id,
          macSecretBase64: created?.macSecretBase64
        },
        'Airtable did not return the webhook ID and signing credentials.'
      );
      if (!(await confirmSettings(client, saved))) {
        throw airtableServiceError('Airtable did not enable notifications for this webhook.');
      }
      return {
        webhookRegistrationIdentifier: saved.webhookId,
        webhookRegistrationPayload: saved,
        ...renewalTimes(created)
      };
    } catch (error) {
      const id = webhookId.safeParse(created?.id);
      if (id.success) {
        try {
          await client.deleteWebhook(id.data);
        } catch {
          ctx.warn({ message: 'airtable_webhook_registration_rollback_failed' });
        }
      } else {
        ctx.warn({ message: 'airtable_webhook_registration_id_unavailable' });
      }
      throw error;
    }
  },
  webhookRenew: async ctx => {
    const saved = parseWithServiceError(
      airtableRegistrationSchema,
      ctx.input.webhookRegistrationPayload,
      'Invalid saved Airtable webhook.'
    );
    const details = parseWithServiceError(
      target,
      ctx.input.webhookTargetPayload,
      'Invalid Airtable webhook target.'
    );
    const legacy = !details.webhookClientId && !details.webhookPatUserId;
    if (
      details.baseId !== saved.baseId ||
      targetIdentifier(details) !== ctx.input.webhookTargetIdentifier ||
      (!legacy && !sameNamespace(saved, details)) ||
      ctx.input.webhookUrl !== saved.webhookUrl
    ) {
      throw airtableServiceError(
        'The Airtable base or URL no longer matches the saved webhook.'
      );
    }
    const client = new Client({ ...ctx.auth, baseId: saved.baseId });
    await assertSavedNamespace(client, ctx.auth, saved);
    const notificationsEnabled = await confirmSettings(client, saved);
    if (!notificationsEnabled) await client.enableWebhookNotifications(saved.webhookId);
    return {
      webhookRegistrationIdentifier: saved.webhookId,
      webhookRegistrationPayload: saved,
      ...renewalTimes(await client.refreshWebhook(saved.webhookId))
    };
  },
  webhookUnregister: async ctx => {
    const saved = parseWithServiceError(
      airtableRegistrationSchema,
      ctx.input.webhookRegistrationPayload,
      'Invalid saved Airtable webhook.'
    );
    const client = new Client({ ...ctx.auth, baseId: saved.baseId });
    const sameIdentity = await assertSavedNamespace(client, ctx.auth, saved);
    try {
      await client.deleteWebhook(saved.webhookId);
    } catch (error) {
      // Only an authorized list in the saved app or verified PAT user's namespace proves absence.
      if (getUpstreamErrorStatus(error) !== 404 || !sameIdentity) throw error;
      const result = parseWithServiceError(
        hookIdentityListSchema,
        await client.listWebhooks(),
        'Airtable could not confirm removal of the webhook.'
      );
      if (result.webhooks.some(hook => hook.id === saved.webhookId)) throw error;
    }
  }
};
