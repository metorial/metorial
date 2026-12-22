import { createHash } from 'node:crypto';
import { isServiceError } from '@lowerdeck/error';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { Client, type ClientConfig } from '../lib/client';
import { openAIServiceError } from '../lib/errors';
import { spec } from '../spec';
import {
  batchEventTypes,
  endpointId,
  envelope,
  eventData,
  eventSchema,
  eventTypes,
  fineTuningEventTypes,
  httpsUrl,
  processOpenAIWebhook,
  registrationSchema,
  responseEventTypes,
  scopeSchema
} from './webhook';

const endpoint = z.object({
  id: endpointId,
  url: httpsUrl,
  object: z.literal('webhook_endpoint')
});
const createdEndpoint = endpoint.extend({
  name: z.string(),
  event_types: z.array(z.string()),
  signing_secret: registrationSchema.shape.signingSecret
});
const page = z.object({
  data: z.array(z.object({ id: endpointId })).max(100),
  has_more: z.boolean(),
  last_id: endpointId.nullable(),
  object: z.literal('list')
});
const deleted = z.object({
  id: endpointId,
  object: z.literal('webhook_endpoint.deleted'),
  deleted: z.literal(true)
});
const NAME = 'Async Job Events';
const scopeFor = ({ token, organizationId, projectId }: ClientConfig) =>
  parseWithServiceError(
    scopeSchema,
    {
      credentialScope: createHash('sha256').update(token).digest('base64url'),
      organizationId: organizationId || undefined,
      projectId: projectId || undefined
    },
    'Enter valid OpenAI organization and project IDs before enabling webhooks.'
  );
const targetId = (scope: z.infer<typeof scopeSchema>) =>
  JSON.stringify([
    scope.organizationId ?? null,
    scope.projectId ?? null,
    scope.credentialScope
  ]);
const status = (error: unknown) =>
  isServiceError(error) ? Number(error.data.upstreamStatus) : undefined;
const getPage = async (client: Client, limit: number, after?: string) => {
  const found = page.safeParse(await client.listWebhookEndpoints(limit, after));
  if (!found.success)
    throw openAIServiceError('OpenAI returned an invalid webhook endpoint list.');
  return found.data;
};
const remove = async (client: Client, id: string) => {
  const result = deleted.safeParse(await client.deleteWebhookEndpoint(id));
  if (!result.success || result.data.id !== id) {
    throw openAIServiceError('OpenAI did not confirm the requested webhook deletion.');
  }
};

const verifyAbsent = async (client: Client, id: string) => {
  const cursors = new Set<string>();
  let after: string | undefined;
  for (let i = 0; i < 10; i++) {
    const result = await getPage(client, 100, after);
    if (result.data.some(item => item.id === id)) {
      throw openAIServiceError('The webhook remains listed in the OpenAI project.');
    }
    if (!result.has_more) return;
    if (!result.last_id)
      throw openAIServiceError('OpenAI did not return a webhook list cursor.');
    after = result.last_id;
    assertNewPageToken(cursors, after, () =>
      openAIServiceError('OpenAI repeated a webhook list cursor.')
    );
  }
  throw openAIServiceError(
    'The webhook could not be confirmed absent within the OpenAI list limit.'
  );
};

export const openAIProjectEvents = triggerGroup(spec, {
  key: 'project_job_events',
  name: 'Project Job Events',
  description:
    'Receive status updates for Responses, batches, and fine-tuning jobs in the connected OpenAI project.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw openAIServiceError('OpenAI project discovery does not accept a page token.');
        const clientConfig = { ...ctx.config, token: ctx.auth.token };
        const scope = scopeFor(clientConfig);
        try {
          await getPage(new Client(clientConfig), 1);
        } catch (error) {
          if (status(error) === 403 || status(error) === 404)
            return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(scope),
              name: scope.projectId ?? 'Connected OpenAI project',
              metadata: scope.projectId ? { projectId: scope.projectId } : {},
              webhookTargetPayload: scope,
              // The project API does not expose a project ID for an implicit scope.
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const clientConfig = { ...ctx.config, token: ctx.auth.token };
        const client = new Client(clientConfig);
        const scope = scopeFor(clientConfig);
        const supplied = scopeSchema.safeParse(ctx.input.webhookTargetPayload);
        if (
          !supplied.success ||
          targetId(supplied.data) !== targetId(scope) ||
          ctx.input.webhookTargetIdentifier !== targetId(scope)
        ) {
          throw openAIServiceError('The selected OpenAI project access has changed.');
        }
        const url = httpsUrl.safeParse(ctx.input.webhookUrl);
        if (!url.success) throw openAIServiceError('An HTTPS webhook URL is required.');
        const result = await client.createWebhookEndpoint({
          url: url.data,
          name: NAME,
          event_types: eventTypes
        });
        const checked = createdEndpoint.safeParse(result);
        if (
          !checked.success ||
          checked.data.url !== url.data ||
          checked.data.name !== NAME ||
          checked.data.event_types.length !== eventTypes.length ||
          !eventTypes.every(type => checked.data.event_types.includes(type))
        ) {
          const createdId = z.object({ id: endpointId }).safeParse(result);
          if (createdId.success) await remove(client, createdId.data.id);
          throw openAIServiceError(
            'OpenAI did not create the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: checked.data.id,
          webhookRegistrationPayload: {
            projectId: scope.projectId,
            organizationId: scope.organizationId,
            endpointId: checked.data.id,
            url: checked.data.url,
            signingSecret: checked.data.signing_secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw openAIServiceError('The saved OpenAI webhook registration is invalid.');
        const { endpointId: id, projectId, organizationId, url } = saved.data;
        const clientConfig = { token: ctx.auth.token, projectId, organizationId };
        const client = new Client(clientConfig);
        try {
          const current = endpoint.safeParse(await client.getWebhookEndpoint(id));
          if (!current.success || current.data.id !== id || current.data.url !== url) {
            throw openAIServiceError('The OpenAI endpoint does not match the saved webhook.');
          }
          await remove(client, id);
        } catch (error) {
          if (status(error) !== 404) throw error;
          // A key can resolve to a different project when no project was pinned.
          // An authenticated list using the saved OpenAI-Project header verifies
          // the original project, even when its credential has been rotated.
          if (!projectId) {
            throw createApiServiceError(
              'OpenAI returned 404, but this webhook was created without an explicit project ID. Check the original project’s OpenAI webhook settings. Set the OpenAI Project ID before enabling new webhooks.',
              {
                reason: 'openai_webhook_project_unverified',
                upstreamStatus: 404,
                parent: error
              }
            );
          }
          await verifyAbsent(client, id);
        }
      }
    },
    process: async ctx => {
      const result = await processOpenAIWebhook(ctx.input);
      if ('skipped' in result) {
        if ((result.response.status ?? 500) >= 400) ctx.warn(result.skipped.reason);
        else ctx.info(result.skipped.reason);
      }
      return result;
    }
  })
  // Automatic webhook subscriptions scope delivery to the verified endpoint.
  .routingMatchers(async () => [])
  .build();

const jobTrigger = <const T extends readonly [string, ...string[]]>(
  key: string,
  name: string,
  description: string,
  types: T
) => {
  const type = z.enum(types);
  const input = envelope.extend({ type, data: eventData });
  const output = z.object({
    eventId: z.string(),
    resourceId: z.string(),
    createdAt: z.number().int().nonnegative(),
    eventType: type
  });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(openAIProjectEvents)
    .input(input)
    .output(output)
    .eventAttributes(['resourceId', 'eventType'])
    .matches(value => input.safeParse(value).success)
    .map(async ctx => ({
      type: ctx.input.type,
      id: ctx.input.id,
      output: {
        eventId: ctx.input.id,
        resourceId: ctx.input.data.id,
        createdAt: ctx.input.created_at,
        eventType: ctx.input.type
      }
    }))
    .build();
};

export const openAIJobTriggers = [
  jobTrigger(
    'batch_finished',
    'Batch Finished',
    'An OpenAI batch completed, failed, expired, or was canceled.',
    batchEventTypes
  ),
  jobTrigger(
    'background_response_finished',
    'Background Response Finished',
    'An OpenAI background response completed, failed, was incomplete, or was canceled.',
    responseEventTypes
  ),
  jobTrigger(
    'fine_tuning_job_finished',
    'Fine-Tuning Job Finished',
    'An OpenAI fine-tuning job succeeded, failed, or was canceled.',
    fineTuningEventTypes
  )
];
