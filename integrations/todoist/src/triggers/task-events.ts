import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { todoistWebhookAppBinding } from '../auth';
import { Client } from '../lib/client';
import { spec } from '../spec';

const providerId = z.string().min(1).max(256);
const registration = z.object({
  clientId: providerId.describe('Client ID of the Todoist OAuth app that owns the webhook.'),
  clientSecret: z
    .string()
    .min(1)
    .max(1024)
    .describe('Client secret of the same Todoist OAuth app.')
});
const events = {
  'item:added': 'task.created',
  'item:updated': 'task.updated',
  'item:deleted': 'task.deleted',
  'item:completed': 'task.completed',
  'item:uncompleted': 'task.reopened'
} as const;
const envelope = z.object({
  event_name: z.string().min(1),
  user_id: providerId,
  triggered_at: z.iso.datetime({ offset: true })
});
const task = z.object({
  id: providerId,
  project_id: providerId,
  content: z.string().optional(),
  description: z.string().optional(),
  checked: z.boolean().optional(),
  is_deleted: z.boolean().optional(),
  url: z.string().optional(),
  due: z
    .object({
      date: z.string(),
      datetime: z.string().nullable().optional(),
      is_recurring: z.boolean().optional(),
      string: z.string().optional(),
      timezone: z.string().nullable().optional(),
      lang: z.string().optional()
    })
    .nullable()
    .optional(),
  completed_at: z.string().nullable().optional()
});
const eventSchema = envelope.extend({
  event_data: task,
  initiator: z.object({ id: providerId }).nullable().optional(),
  deliveryId: providerId
});
const matcher = (appBinding: string, userId: string) => ({ appBinding, userId });

export let taskEvents = triggerGroup(spec, {
  key: 'task_events',
  name: 'Task Events',
  description:
    'Receive task changes for users who authorized the configured Todoist OAuth app.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          'Open your app in the [Todoist App Management Console](https://app.todoist.com/app_console) and enter its Client ID and Client Secret here.',
          'Complete this setup before saving or testing the webhook in Todoist. Connect using OAuth with this same app; personal API tokens do not activate webhooks.',
          `In Todoist, use \`${ctx.input.webhookUrl}\` as the Webhook Callback URL and enable \`item:added\`, \`item:updated\`, \`item:deleted\`, \`item:completed\`, and \`item:uncompleted\`.`
        ].join('\n\n')
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registration,
          ctx.input.userWebhookRegistrationPayload,
          'Enter the Todoist OAuth app Client ID and Client Secret.'
        )
      })
    },
    process: async ctx => {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        let code = `todoist_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      let saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405, { Allow: 'POST' });
      let signature = request.headers.get('x-todoist-hmac-sha256');
      if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature))
        return reject('signature_invalid', 401);
      let raw = new Uint8Array(await request.arrayBuffer());
      // Todoist signs with the owning OAuth app's secret; that authenticates the
      // registration's application identity. The signed recipient is user_id, not initiator.id.
      if (
        !verifyHmacSignature({
          secret: saved.data.clientSecret,
          payload: raw,
          signature,
          digest: 'base64'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('json_invalid', 400);
      }
      let header = envelope.safeParse(body);
      if (!header.success) return reject('envelope_invalid', 400);
      let elapsed = Date.now() - Date.parse(header.data.triggered_at);
      // The service retries up to three times at 15-minute intervals.
      if (elapsed < -5 * 60_000 || elapsed > 90 * 60_000)
        return reject('timestamp_outside_window', 401);
      if (!Object.hasOwn(events, header.data.event_name))
        return reject('event_unsupported', 200);
      let delivery = providerId.safeParse(request.headers.get('x-todoist-delivery-id'));
      if (!delivery.success) return reject('delivery_id_invalid', 400);
      let event = eventSchema.safeParse({ ...(body as object), deliveryId: delivery.data });
      if (!event.success) return reject('event_invalid', 400);
      return {
        events: [
          {
            payload: event.data,
            matchers: [
              matcher(
                todoistWebhookAppBinding(saved.data.clientId, saved.data.clientSecret),
                event.data.user_id
              )
            ],
            idempotencyKey: delivery.data
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    if (!ctx.auth.webhookAppBinding) return [];
    let user = await new Client(ctx.auth).getUser();
    let userId = parseWithServiceError(
      providerId,
      user.id,
      'Todoist did not return a user ID.'
    );
    return [matcher(ctx.auth.webhookAppBinding, userId)];
  })
  .build();

export let taskEventTriggers = (
  [
    ['item:added', 'task_created', 'Task Created'],
    ['item:updated', 'task_updated', 'Task Updated'],
    ['item:deleted', 'task_deleted', 'Task Deleted'],
    ['item:completed', 'task_completed', 'Task Completed'],
    ['item:uncompleted', 'task_reopened', 'Task Reopened']
  ] as const
).map(([wire, key, name]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(taskEvents)
    .input(eventSchema.refine(value => value.event_name === wire))
    .output(
      z.object({
        taskId: providerId,
        projectId: providerId,
        userId: providerId,
        initiatorId: providerId.optional(),
        occurredAt: z.string(),
        task
      })
    )
    .eventAttributes(['taskId', 'projectId', 'userId'])
    .matches(payload => {
      let event = eventSchema.safeParse(payload);
      return event.success && event.data.event_name === wire;
    })
    .map(async ({ input }) => ({
      type: events[wire as keyof typeof events],
      id: input.deliveryId,
      output: {
        taskId: input.event_data.id,
        projectId: input.event_data.project_id,
        userId: input.user_id,
        initiatorId: input.initiator?.id,
        occurredAt: input.triggered_at,
        task: input.event_data
      }
    }))
    .build()
);
