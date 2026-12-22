import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const types = ['task.created', 'comment.created'] as const;
const webhookId = z.number().int().positive();
const registration = z.object({
  webhookIds: z.array(webhookId),
  secret: z.string().min(32),
  credential: z.string()
});
const eventSchema = z.object({
  event: z.enum(types),
  data: z.looseObject({ id: z.union([z.number(), z.string().min(1)]) })
});
const text = z.string().nullish().catch(undefined);
const number = z.number().nullish().catch(undefined);
const strings = z.array(z.string()).optional().catch(undefined);
const identifier = (token: string) => `webvizio:${seenEntryKey(token)}`;

async function remove(client: Client, id: number, sameCredential: boolean) {
  try {
    await client.unsubscribeWebhook(id);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404 || !sameCredential) throw error;
  }
}

export const feedbackEvents = triggerGroup(spec, {
  key: 'feedback_events',
  name: 'Feedback Events',
  description:
    'New tasks and comments created in Webvizio. Requires a plan with REST Hooks (Advanced or Enterprise).',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Unexpected Webvizio page token.');
        return {
          targets: [
            {
              name: 'Webvizio account',
              webhookTargetIdentifier: identifier(ctx.auth.token),
              webhookTargetPayload: {},
              metadata: {},
              targetOwnership: 'single_user' as const
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        if (
          ctx.input.webhookTargetIdentifier !== identifier(ctx.auth.token) ||
          !ctx.input.webhookUrl.startsWith('https://')
        )
          throw createApiServiceError('Invalid Webvizio target or webhook URL.');
        const client = new Client(ctx.auth);
        const secret = randomBytes(32).toString('hex');
        const webhookIds: number[] = [];
        try {
          for (const event of types) {
            const url = new URL(ctx.input.webhookUrl);
            url.searchParams.set('secret', secret);
            url.searchParams.set('event', event);
            const created = parseWithServiceError(
              z.object({ id: webhookId }),
              await client.subscribeWebhook({ url: url.toString(), event }),
              'Webvizio did not return the created webhook.'
            );
            webhookIds.push(created.id);
          }
        } catch (error) {
          for (const id of webhookIds) await remove(client, id, true);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: webhookIds.join(','),
          webhookRegistrationPayload: {
            webhookIds,
            secret,
            credential: seenEntryKey(ctx.auth.token)
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Webvizio webhook registration.'
        );
        const client = new Client(ctx.auth);
        const same = saved.credential === seenEntryKey(ctx.auth.token);
        for (const id of saved.webhookIds) await remove(client, id, same);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number) => {
        const code = `webvizio_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const query = new URL(request.url).searchParams;
      if (!timingSafeStringEqual(saved.data.secret, query.get('secret')))
        return skip('secret_invalid', 401);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return skip('json_invalid', 400);
      }
      const events = (Array.isArray(body) ? body : [body]).flatMap(data => {
        const event = eventSchema.safeParse({ event: query.get('event'), data });
        if (!event.success) return [];
        return [
          {
            payload: event.data,
            // Automatic registrations route by target subscription.
            matchers: [],
            idempotencyKey: `${event.data.event}:${event.data.data.id}`
          }
        ];
      });
      if (!events.length) return skip('event_unsupported', 200);
      return { events, response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const newTask = SlateTrigger.create(spec, {
  key: 'task_created',
  name: 'Task Created',
  description: 'A task was created in the Webvizio interface.'
})
  .triggerGroup(feedbackEvents)
  .input(eventSchema)
  .output(
    z.object({
      taskId: z.string(),
      number: z.number().optional(),
      projectId: z.number().optional(),
      name: z.string().optional(),
      description: z.string().optional(),
      status: z.string().optional(),
      priority: z.string().optional(),
      author: z.string().optional(),
      assignees: z.array(z.string()).optional(),
      tags: z.array(z.string()).optional(),
      createdAt: z.string().optional()
    })
  )
  .eventAttributes(['taskId', 'projectId', 'status', 'priority'])
  .matches(value => eventSchema.safeParse(value).data?.event === 'task.created')
  .map(async ({ input: { data } }) => ({
    type: 'task.created',
    id: `task.created:${data.id}`,
    output: {
      taskId: String(data.id),
      number: number.parse(data.number) ?? undefined,
      projectId: number.parse(data.projectId) ?? undefined,
      name: text.parse(data.name) ?? undefined,
      description: text.parse(data.description) ?? undefined,
      status: text.parse(data.status) ?? undefined,
      priority: text.parse(data.priority) ?? undefined,
      author: text.parse(data.author) ?? undefined,
      assignees: strings.parse(data.assignees),
      tags: strings.parse(data.tags),
      createdAt: text.parse(data.createdAt) ?? undefined
    }
  }))
  .build();

export const newComment = SlateTrigger.create(spec, {
  key: 'comment_created',
  name: 'Comment Created',
  description: 'A comment was added to a task in the Webvizio interface.'
})
  .triggerGroup(feedbackEvents)
  .input(eventSchema)
  .output(
    z.object({
      commentId: z.string(),
      taskId: z.number().optional(),
      author: z.string().optional(),
      body: z.string().optional(),
      createdAt: z.string().optional()
    })
  )
  .eventAttributes(['commentId', 'taskId'])
  .matches(value => eventSchema.safeParse(value).data?.event === 'comment.created')
  .map(async ({ input: { data } }) => ({
    type: 'comment.created',
    id: `comment.created:${data.id}`,
    output: {
      commentId: String(data.id),
      taskId: number.parse(data.taskId) ?? undefined,
      author: text.parse(data.author) ?? undefined,
      body: text.parse(data.body) ?? undefined,
      createdAt: text.parse(data.createdAt) ?? undefined
    }
  }))
  .build();
