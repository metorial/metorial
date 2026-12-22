import { createHash, randomBytes } from 'node:crypto';
import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateTriggerGroupWebhookAutoRegistrationParameters
} from '@slates/provider';
import { z } from 'zod';
import { typeformBaseUrlSchema } from '../config';
import { TypeformClient } from '../lib/client';
import { typeformServiceError } from '../lib/errors';
import { formIdSchema } from './event-schemas';

type Config = { baseUrl: z.infer<typeof typeformBaseUrlSchema> };
type Auth = { token: string };
const targetSchema = z.object({ formId: formIdSchema, baseUrl: typeformBaseUrlSchema });
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const identitySchema = z.object({ id: z.string().min(1), tag: z.string().min(1) });
// In saved registrations, baseUrl is the webhook origin, not the discovery origin.
export const typeformRegistrationSchema = targetSchema.extend({
  webhookId: z.string().min(1),
  tag: z.string().regex(/^events-[a-f0-9]{32}$/),
  signingSecret: z.string().regex(/^[a-f0-9]{64}$/)
});
const createdSchema = identitySchema.extend({
  form_id: formIdSchema,
  url: httpsUrl,
  enabled: z.literal(true),
  verify_ssl: z.literal(true),
  secret: z.string().optional(),
  event_types: z.record(z.string(), z.boolean())
});
const formsSchema = z.object({
  page_count: z.number().int().nonnegative(),
  items: z.array(z.object({ id: formIdSchema, title: z.string() })).max(200)
});
const formSchema = z.object({
  id: formIdSchema,
  _links: z.object({ responses: httpsUrl }),
  settings: z
    .object({
      milestones: z.array(z.object({ status: z.string() })).optional()
    })
    .optional()
});
const maxPages = 10;
const pageSchema = z.number().int().min(2).max(maxPages);
const targetIdentifier = (target: z.infer<typeof targetSchema>) =>
  JSON.stringify([target.baseUrl, target.formId]);
const lifecycleClient = (token: string, baseUrl: Config['baseUrl']) =>
  new TypeformClient({ token, baseUrl, maxRedirects: 0 });

const webhookOrigin = (responsesUrl: string) => {
  const { origin } = new URL(responsesUrl);
  // https://www.typeform.com/developers/get-started/responses-data-center/
  // US and legacy EU share tokens. EU2 uses its own tokens and OAuth endpoints.
  if (origin === 'https://api.typeform.eu') {
    throw typeformServiceError(
      'Typeform webhooks do not support the new EU (EU2) data center.'
    );
  }
  return parseWithServiceError(
    typeformBaseUrlSchema,
    origin,
    'Typeform returned an unsupported API origin for this form.'
  );
};

export const typeformAutoRegistration: SlateTriggerGroupWebhookAutoRegistrationParameters<
  Config,
  Auth
> = {
  webhookTargetList: async ctx => {
    const page =
      ctx.input.pageToken === null
        ? 1
        : parseWithServiceError(
            pageSchema,
            ctx.input.pageToken,
            'Invalid Typeform page token.'
          );
    const client = lifecycleClient(ctx.auth.token, ctx.config.baseUrl);
    const { items, page_count: pageCount } = parseWithServiceError(
      formsSchema,
      await client.listForms({ page, pageSize: 200, sortBy: 'created_at', orderBy: 'asc' }),
      'Typeform returned an invalid forms page.'
    );
    const targets = [...new Map(items.map(item => [item.id, item])).values()].map(form => {
      const target = { baseUrl: ctx.config.baseUrl, formId: form.id };
      return {
        webhookTargetIdentifier: targetIdentifier(target),
        webhookTargetPayload: target,
        name: form.title || form.id,
        metadata: { formId: form.id },
        targetOwnership: 'multi_user' as const
      };
    });
    const isPartial = page === maxPages && page < pageCount;
    if (isPartial) ctx.warn({ message: 'typeform_webhook_discovery_page_limit' });
    return {
      targets,
      nextPageToken: page < pageCount && !isPartial ? page + 1 : null,
      isPartial
    };
  },
  webhookRegister: async ctx => {
    const target = parseWithServiceError(
      targetSchema,
      ctx.input.webhookTargetPayload,
      'Invalid Typeform webhook target.'
    );
    if (
      target.baseUrl !== ctx.config.baseUrl ||
      targetIdentifier(target) !== ctx.input.webhookTargetIdentifier
    ) {
      throw typeformServiceError('The Typeform form does not match the webhook target.');
    }
    const formsClient = lifecycleClient(ctx.auth.token, target.baseUrl);
    const form = parseWithServiceError(
      formSchema,
      await formsClient.getForm(target.formId),
      'Typeform returned an invalid form for this webhook.'
    );
    if (form.id !== target.formId) {
      throw typeformServiceError('Typeform returned a different form for this webhook.');
    }
    // Rebuild webhook requests from a validated origin and the verified form ID.
    const baseUrl = webhookOrigin(form._links.responses);
    const client = lifecycleClient(ctx.auth.token, baseUrl);
    // Completed responses should work even on forms that cannot collect partial responses.
    const partial =
      form.settings?.milestones?.some(point => point.status === 'active') ?? false;
    const url = parseWithServiceError(
      httpsUrl,
      ctx.input.webhookUrl,
      'Typeform requires an HTTPS webhook URL.'
    );
    // PUT is an upsert; use the same tag on retries for the same receiver URL.
    const tag = `events-${createHash('sha256').update(url).digest('hex').slice(0, 32)}`;
    const signingSecret = randomBytes(32).toString('hex');
    const created = await client.createOrUpdateWebhook(target.formId, tag, {
      url,
      secret: signingSecret,
      enabled: true,
      verifySsl: true,
      eventTypes: { form_response: true, form_response_partial: partial }
    });
    const result = createdSchema.safeParse(created);
    if (
      !result.success ||
      result.data.url !== url ||
      result.data.tag !== tag ||
      result.data.form_id !== target.formId ||
      (result.data.secret !== undefined && result.data.secret !== signingSecret) ||
      Object.entries(result.data.event_types).filter(([, enabled]) => enabled).length !==
        (partial ? 2 : 1) ||
      result.data.event_types.form_response !== true ||
      (result.data.event_types.form_response_partial === true) !== partial
    ) {
      try {
        await client.deleteWebhook(target.formId, tag);
      } catch {
        ctx.warn({ message: 'typeform_webhook_registration_rollback_failed' });
      }
      throw typeformServiceError(
        'Typeform did not confirm the requested webhook configuration.'
      );
    }
    return {
      webhookRegistrationIdentifier: result.data.id,
      webhookRegistrationPayload: {
        formId: target.formId,
        baseUrl,
        webhookId: result.data.id,
        tag,
        signingSecret
      }
    };
  },
  webhookUnregister: async ctx => {
    const saved = parseWithServiceError(
      typeformRegistrationSchema,
      ctx.input.webhookRegistrationPayload,
      'Invalid saved Typeform webhook.'
    );
    // Both supported origins accept the connection's token. Verify access and hook
    // identity in the saved origin, which can differ from the Forms API origin.
    const client = lifecycleClient(ctx.auth.token, saved.baseUrl);
    try {
      const hook = parseWithServiceError(
        identitySchema.extend({ form_id: formIdSchema }),
        await client.getWebhook(saved.formId, saved.tag),
        'Typeform returned invalid webhook identity.'
      );
      if (
        hook.id !== saved.webhookId ||
        hook.tag !== saved.tag ||
        hook.form_id !== saved.formId
      ) {
        throw typeformServiceError(
          'The current Typeform webhook does not match the saved webhook.'
        );
      }
      await client.deleteWebhook(saved.formId, saved.tag);
    } catch (error) {
      if (getUpstreamErrorStatus(error) !== 404) throw error;
      const { items } = parseWithServiceError(
        z.object({
          items: z.array(identitySchema.extend({ form_id: z.literal(saved.formId) }))
        }),
        await client.listWebhooks(saved.formId),
        'Typeform could not confirm removal of the webhook.'
      );
      if (items.some(hook => hook.id === saved.webhookId || hook.tag === saved.tag))
        throw error;
    }
  }
};
