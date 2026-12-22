import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const resourceId = z.string().regex(/^[A-Za-z0-9_-]+$/);
const target = z.object({ origin: z.url(), workspaceId: resourceId, surveyId: resourceId });
const receipt = z.object({ id: resourceId });
const secret = z.string().regex(/^whsec_[A-Za-z0-9+/]{43}=$/);
const saved = target.extend({ webhookId: resourceId, secret });
const rawTypes = ['responseCreated', 'responseUpdated', 'responseFinished'] as const;
const eventName = z.enum(rawTypes);
const envelope = z.object({ event: z.string().min(1), webhookId: resourceId });
const answers = z.record(z.string(), z.unknown());
const response = z.looseObject({
  id: resourceId,
  surveyId: resourceId,
  finished: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  data: answers,
  dataByQuestionCode: answers.optional()
});
const eventSchema = envelope.extend({
  event: eventName,
  messageId: resourceId,
  data: response
});
const outputSchema = z.object({
  responseId: resourceId,
  surveyId: resourceId,
  finished: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  answers,
  answersByQuestionCode: answers.optional(),
  response
});
const targetKey = (data: z.infer<typeof target>) =>
  JSON.stringify([data.origin, data.workspaceId, data.surveyId]);
const readTarget = (value: unknown) =>
  parseWithServiceError(target, value, 'Invalid Formbricks survey target.');

async function managedWorkspaces(client: Client) {
  try {
    const permissions = await client.listWorkspacePermissions();
    return new Set(
      permissions
        .filter(entry => entry.permission === 'manage')
        .map(entry => entry.workspaceId)
    );
  } catch (error) {
    const status = getUpstreamErrorStatus(error);
    if (status !== 401 && status !== 403 && status !== 404) throw error;
    throw createApiServiceError(
      'Formbricks could not verify webhook permissions. Use a current instance and an API key with Organization Read and workspace Manage access.'
    );
  }
}

async function requireManage(client: Client, workspaceId: string) {
  if (!(await managedWorkspaces(client)).has(workspaceId))
    throw createApiServiceError(
      'Formbricks webhooks require Manage access on this exact workspace.'
    );
}

export const surveyResponses = triggerGroup(spec, {
  key: 'survey_responses',
  name: 'Survey Responses',
  eventSchema
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        const client = new Client({ ...ctx.auth, baseUrl: ctx.config.baseUrl });
        const offset =
          ctx.input.pageToken === null
            ? 0
            : parseWithServiceError(
                z.number().int().min(250).max(2250).multipleOf(250),
                ctx.input.pageToken,
                'Invalid Formbricks survey page.'
              );
        const managed = await managedWorkspaces(client);
        if (managed.size === 0) return { targets: [], nextPageToken: null };
        const surveys = await client.listWebhookSurveys(offset);
        const targets = new Map<
          string,
          {
            webhookTargetIdentifier: string;
            webhookTargetPayload: z.infer<typeof target>;
            targetOwnership: 'multi_user';
            name: string;
            metadata: { workspaceId: string; surveyId: string };
          }
        >();
        for (const survey of surveys) {
          // Legacy environment IDs do not prove which workspace this key can manage.
          if (!survey.workspaceId || !managed.has(survey.workspaceId)) continue;
          const payload = readTarget({
            origin: client.origin,
            workspaceId: survey.workspaceId,
            surveyId: survey.id
          });
          const key = targetKey(payload);
          targets.set(key, {
            webhookTargetIdentifier: key,
            webhookTargetPayload: payload,
            targetOwnership: 'multi_user',
            name: survey.name || survey.id,
            metadata: { workspaceId: payload.workspaceId, surveyId: survey.id }
          });
        }
        const more = surveys.length === 250;
        const partial = more && offset === 2250;
        if (partial) ctx.warn('formbricks_webhook_discovery_limit');
        return {
          targets: [...targets.values()],
          nextPageToken: more && !partial ? offset + 250 : null,
          ...(partial ? { isPartial: true } : {})
        };
      },
      async webhookRegister(ctx) {
        const client = new Client({ ...ctx.auth, baseUrl: ctx.config.baseUrl });
        const payload = readTarget(ctx.input.webhookTargetPayload);
        if (
          payload.origin !== client.origin ||
          targetKey(payload) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError(
            'The Formbricks survey does not match the discovered target.'
          );
        const url = parseWithServiceError(
          z.url({ protocol: /^https$/ }),
          ctx.input.webhookUrl,
          'Formbricks requires a public HTTPS callback URL.'
        );
        const survey = await client.getSurvey(payload.surveyId);
        if (survey.id !== payload.surveyId || survey.workspaceId !== payload.workspaceId)
          throw createApiServiceError(
            'The Formbricks survey moved or does not expose a workspace ID. Use a current instance.'
          );
        // POST only needs Write; verify DELETE capability before any mutation.
        await requireManage(client, payload.workspaceId);
        const created = await client.createResponseWebhook({
          name: 'Survey response events',
          source: 'user',
          workspaceId: payload.workspaceId,
          surveyIds: [payload.surveyId],
          triggers: [...rawTypes],
          url
        });
        const { id } = parseWithServiceError(
          receipt,
          created,
          'Formbricks did not return a usable webhook ID. Check for an orphaned webhook before retrying.'
        );
        const config = receipt
          .extend({
            secret,
            source: z.literal('user'),
            url: z.literal(url),
            workspaceId: z.literal(payload.workspaceId),
            surveyIds: z.tuple([z.literal(payload.surveyId)]),
            triggers: z
              .array(eventName)
              .length(rawTypes.length)
              .refine(values => new Set(values).size === rawTypes.length)
          })
          .safeParse(created);
        if (!config.success) {
          await client.deleteResponseWebhook(id);
          throw createApiServiceError(
            'Formbricks did not create an exact signed webhook. Use a current signed-webhook release.'
          );
        }
        return {
          webhookRegistrationIdentifier: id,
          webhookRegistrationPayload: { ...payload, webhookId: id, secret: config.data.secret }
        };
      },
      async webhookUnregister(ctx) {
        const payload = parseWithServiceError(
          saved,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Formbricks webhook.'
        );
        const client = new Client({ ...ctx.auth, baseUrl: ctx.config.baseUrl });
        if (payload.origin !== client.origin)
          throw createApiServiceError(
            'The saved webhook belongs to another Formbricks instance.'
          );
        await requireManage(client, payload.workspaceId);
        const belongs = receipt.extend({ workspaceId: z.literal(payload.workspaceId) });
        const verify = (value: unknown) => {
          if (
            parseWithServiceError(
              belongs,
              value,
              'The Formbricks webhook belongs to another workspace.'
            ).id !== payload.webhookId
          )
            throw createApiServiceError('Formbricks returned an unexpected webhook ID.');
        };
        const confirmMissing = async (error: unknown) => {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          // Formbricks distinguishes denied reads from missing hooks. Recheck
          // the exact workspace's permission in case access changed mid-cleanup.
          await requireManage(client, payload.workspaceId);
        };
        try {
          verify(await client.getResponseWebhook(payload.webhookId));
        } catch (error) {
          await confirmMissing(error);
          return;
        }
        try {
          verify(await client.deleteResponseWebhook(payload.webhookId));
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          try {
            await client.getResponseWebhook(payload.webhookId);
          } catch (readError) {
            await confirmMissing(readError);
            return;
          }
          throw error;
        }
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`formbricks_webhook_${reason}`);
        return skipWebhook(`formbricks_webhook_${reason}`, { status, headers });
      };
      const registration = saved.safeParse(webhookRegistrationPayload);
      if (!registration.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const messageId = request.headers.get('webhook-id');
      const timestamp = request.headers.get('webhook-timestamp');
      const signatures = (request.headers.get('webhook-signature') ?? '')
        .split(/\s+/)
        .filter(value => /^v1,[A-Za-z0-9+/]{43}=$/.test(value));
      if (
        !resourceId.safeParse(messageId).success ||
        !messageId ||
        !timestamp ||
        !/^[1-9]\d{0,15}$/.test(timestamp) ||
        !signatures.length
      )
        return skip('signature_invalid', 401);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300)
        return skip('timestamp_outside_window', 401);
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      const payload = Buffer.concat([Buffer.from(`${messageId}.${timestamp}.`), raw]);
      const key = Buffer.from(registration.data.secret.slice(6), 'base64');
      if (
        !signatures.some(signature =>
          verifyHmacSignature({
            secret: key,
            payload,
            signature,
            prefix: 'v1,',
            digest: 'base64'
          })
        )
      )
        return skip('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('body_invalid', 400);
      }
      const header = envelope.safeParse(json);
      if (!header.success) return skip('payload_invalid', 400);
      if (header.data.webhookId !== registration.data.webhookId)
        return skip('target_mismatch', 403);
      const event = eventName.safeParse(header.data.event);
      if (!event.success) return skip('event_unsupported', 200);
      const body = response.safeParse((json as { data?: unknown }).data);
      if (!body.success) return skip('payload_invalid', 400);
      if (body.data.surveyId !== registration.data.surveyId)
        return skip('target_mismatch', 403);
      return {
        // Automatic webhook routing uses the target subscription.
        events: [
          {
            payload: { ...header.data, event: event.data, messageId, data: body.data },
            matchers: [],
            idempotencyKey: messageId
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhook routing uses the target subscription.
  .build();

const responseTrigger = (
  event: z.infer<typeof eventName>,
  key: string,
  name: string,
  type: string
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(surveyResponses)
    .input(eventSchema.extend({ event: z.literal(event) }))
    .output(outputSchema)
    .eventAttributes(['surveyId', 'responseId', 'finished'])
    .matches(payload => eventSchema.safeParse(payload).data?.event === event)
    .map(async ({ input: { data, messageId } }) => ({
      type,
      id: messageId,
      output: {
        responseId: data.id,
        surveyId: data.surveyId,
        finished: data.finished,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
        answers: data.data,
        answersByQuestionCode: data.dataByQuestionCode,
        response: data
      }
    }))
    .build();

export const responseCreated = responseTrigger(
  'responseCreated',
  'response_created',
  'Response Created',
  'response.created'
);
export const responseUpdated = responseTrigger(
  'responseUpdated',
  'response_updated',
  'Response Updated',
  'response.updated'
);
export const responseFinished = responseTrigger(
  'responseFinished',
  'response_finished',
  'Response Finished',
  'response.finished'
);
