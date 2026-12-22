import { createHash } from 'node:crypto';
import { isServiceError } from '@lowerdeck/error';
import { assertNewPageToken, SlateTrigger, triggerGroup } from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { geminiServiceError } from '../lib/errors';
import { spec } from '../spec';
import {
  batchEventTypes,
  endpointId,
  eventSchema,
  eventTypes,
  httpsUrl,
  processGeminiWebhook,
  registrationSchema,
  scopeSchema
} from './webhook';

const endpoint = z.object({ id: endpointId, uri: httpsUrl });
const createdEndpoint = endpoint.extend({
  name: z.string(),
  state: z.literal('enabled'),
  subscribed_events: z.array(z.string()),
  new_signing_secret: registrationSchema.shape.signingSecret
});
const page = z.object({
  webhooks: z
    .array(z.object({ id: endpointId }))
    .max(1000)
    .optional(),
  next_page_token: z.string().optional()
});
const NAME = 'Async Job Events';
const credentialScope = (token: string) =>
  createHash('sha256').update(token).digest('base64url');
const targetId = (scope: z.infer<typeof scopeSchema>) =>
  `${scope.apiVersion}:${scope.credentialScope}`;
const status = (error: unknown) =>
  isServiceError(error) ? Number(error.data.upstreamStatus) : undefined;
const getPage = async (client: Client, pageSize: number, pageToken?: string) => {
  const found = page.safeParse(await client.listWebhooks(pageSize, pageToken));
  if (!found.success) throw geminiServiceError('Gemini returned an invalid webhook list.');
  return found.data;
};
const verifyAbsent = async (client: Client, id: string) => {
  const tokens = new Set<string>();
  let pageToken: string | undefined;
  for (let i = 0; i < 10; i++) {
    const result = await getPage(client, 1000, pageToken);
    if (result.webhooks?.some(item => item.id === id)) {
      throw geminiServiceError('The webhook remains listed in the Gemini project.');
    }
    pageToken = result.next_page_token || undefined;
    if (!pageToken) return;
    assertNewPageToken(tokens, pageToken, () =>
      geminiServiceError('Gemini repeated a webhook list page token.')
    );
  }
  throw geminiServiceError(
    'The webhook could not be confirmed absent within the Gemini list limit.'
  );
};

export const geminiProjectEvents = triggerGroup(spec, {
  key: 'project_job_events',
  name: 'Project Job Events',
  description:
    'Receive batch processing and video generation events from the connected Gemini project.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken != null)
          throw geminiServiceError('Gemini project discovery does not accept a page token.');
        const scope = {
          apiVersion: ctx.config.apiVersion,
          credentialScope: credentialScope(ctx.auth.token)
        };
        try {
          await getPage(new Client({ ...scope, token: ctx.auth.token }), 1);
        } catch (error) {
          if (status(error) === 403 || status(error) === 404)
            return { targets: [], nextPageToken: null };
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId(scope),
              name: 'Connected Gemini project',
              metadata: {},
              webhookTargetPayload: scope,
              // Gemini API keys are project-bound but do not expose that project's ID here.
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const scope = {
          apiVersion: ctx.config.apiVersion,
          credentialScope: credentialScope(ctx.auth.token)
        };
        const supplied = scopeSchema.safeParse(ctx.input.webhookTargetPayload);
        if (
          !supplied.success ||
          targetId(supplied.data) !== targetId(scope) ||
          ctx.input.webhookTargetIdentifier !== targetId(scope)
        ) {
          throw geminiServiceError('The selected Gemini project access has changed.');
        }
        const url = httpsUrl.safeParse(ctx.input.webhookUrl);
        if (!url.success) throw geminiServiceError('An HTTPS webhook URL is required.');
        const client = new Client({ apiVersion: scope.apiVersion, token: ctx.auth.token });
        const result = await client.createWebhook({
          uri: url.data,
          name: NAME,
          subscribed_events: eventTypes
        });
        const checked = createdEndpoint.safeParse(result);
        if (
          !checked.success ||
          checked.data.uri !== url.data ||
          checked.data.name !== NAME ||
          checked.data.subscribed_events.length !== eventTypes.length ||
          !eventTypes.every(type => checked.data.subscribed_events.includes(type))
        ) {
          const createdId = z.object({ id: endpointId }).safeParse(result);
          if (createdId.success) await client.deleteWebhook(createdId.data.id);
          throw geminiServiceError(
            'Gemini did not create the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: checked.data.id,
          webhookRegistrationPayload: {
            ...scope,
            endpointId: checked.data.id,
            url: checked.data.uri,
            signingSecret: checked.data.new_signing_secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw geminiServiceError('The saved Gemini webhook registration is invalid.');
        const { apiVersion, endpointId: id, url } = saved.data;
        const client = new Client({ apiVersion, token: ctx.auth.token });
        try {
          const current = endpoint.safeParse(await client.getWebhook(id));
          if (!current.success || current.data.id !== id || current.data.uri !== url) {
            throw geminiServiceError('The Gemini endpoint does not match the saved webhook.');
          }
          await client.deleteWebhook(id);
        } catch (error) {
          if (
            status(error) !== 404 ||
            credentialScope(ctx.auth.token) !== saved.data.credentialScope
          )
            throw error;
          await verifyAbsent(client, id);
        }
      }
    },
    process: async ctx => {
      const result = await processGeminiWebhook(ctx.input);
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
  const input = eventSchema.extend({ type });
  const output = z.object({
    jobId: z.string(),
    eventType: type,
    occurredAt: z.iso.datetime({ offset: true }),
    outputFileUri: z.string().optional(),
    fileName: z.string().optional(),
    errorCode: z.string().optional(),
    errorMessage: z.string().optional()
  });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(geminiProjectEvents)
    .input(input)
    .output(output)
    .eventAttributes(['jobId', 'eventType'])
    .matches(value => input.safeParse(value).success)
    .map(async ctx => ({
      type: ctx.input.type,
      id: ctx.input.deliveryId,
      output: {
        jobId: ctx.input.data.id,
        eventType: ctx.input.type,
        occurredAt: ctx.input.timestamp,
        outputFileUri: ctx.input.data.output_file_uri,
        fileName: ctx.input.data.file_name,
        errorCode: ctx.input.data.error_code?.toString(),
        errorMessage: ctx.input.data.error_message
      }
    }))
    .build();
};

export const geminiJobTriggers = [
  jobTrigger(
    'batch_finished',
    'Batch Finished',
    'A Gemini batch succeeded, failed, or expired.',
    batchEventTypes
  ),
  jobTrigger(
    'video_generated',
    'Video Generated',
    'A Gemini video generation job finished successfully.',
    ['video.generated']
  )
];
