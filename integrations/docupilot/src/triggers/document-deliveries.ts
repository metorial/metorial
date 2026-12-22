import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const tokenHeader = 'X-Docupilot-Delivery-Token';
const workspaceHeader = 'X-Docupilot-Workspace-Id';
const generationHeader = 'X-Docupilot-Generation-Id';
const identifier = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const registrationSchema = z.object({
  workspaceId: identifier.meta({
    title: 'Workspace ID',
    description:
      'The ID from the same Docupilot Workspace Settings used to connect your account.'
  }),
  deliveryToken: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/)
    .meta({
      title: 'Delivery token',
      description:
        'A new random 64-character hexadecimal secret. Do not reuse your API key or secret.'
    })
});
const eventSchema = z.object({
  workspaceId: identifier,
  generationId: identifier,
  fileName: z.string().min(1).max(1024)
});

const matcher = (workspaceId: string) => ({ workspaceId });
const eventId = (row: z.infer<typeof eventSchema>) =>
  JSON.stringify([row.workspaceId, row.generationId]);

export const documentDeliveries = triggerGroup(spec, {
  key: 'document_deliveries',
  name: 'Document Deliveries',
  description:
    'Watch completed document merges from templates with a configured WebHook delivery.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        partialWebhookRegistrationPayload: {},
        webhookSetupDocument: [
          '1. Enter your Docupilot Workspace ID and create a fresh, random 64-character hexadecimal secret. Finish this setup before saving or testing a WebHook delivery.',
          '2. In that workspace, open a document template you can edit. Under **Deliveries**, add a **WebHook** delivery. Set **Post URL** to:',
          `   \`${ctx.input.webhookUrl}\``,
          `3. Under **Headers**, set \`${tokenHeader}\` to your delivery token and \`${workspaceHeader}\` to the Workspace ID saved in step 1.`,
          `4. Set \`${generationHeader}\` to the template’s merge variable that receives a unique generation ID, for example \`{{generation_id}}\`. Supply a new ID with each document merge, keep it unchanged for retries, and make it unique across all watched templates in this workspace.`,
          '5. Save the delivery and repeat for any other templates to watch. To stop these events, remove the WebHook delivery from the watched templates.'
        ].join('\n')
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          {
            ...ctx.input.partialWebhookRegistrationPayload,
            ...ctx.input.userWebhookRegistrationPayload
          },
          'Enter a valid Docupilot Workspace ID and a 64-character hexadecimal delivery token.'
        )
      })
    },
    process: async ctx => {
      const { request } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `docupilot_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '', headers });
      };
      const registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!registration.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });

      const token = request.headers.get(tokenHeader);
      if (
        !token ||
        !/^[a-fA-F0-9]{64}$/.test(token) ||
        !timingSafeStringEqual(registration.data.deliveryToken, token)
      ) {
        return reject('invalid_token', 401);
      }
      if (request.headers.get(workspaceHeader) !== registration.data.workspaceId) {
        return reject('workspace_mismatch', 403);
      }
      if (!/^multipart\/form-data\s*;/i.test(request.headers.get('content-type') ?? '')) {
        return reject('invalid_content_type', 400);
      }

      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        return reject('invalid_multipart', 400);
      }
      const files = form.getAll('file');
      const fileNames = form.getAll('file_name');
      const file = files[0];
      if (
        files.length !== 1 ||
        !file ||
        typeof file === 'string' ||
        file.size === 0 ||
        fileNames.length !== 1
      ) {
        return reject('invalid_document', 400);
      }
      const event = eventSchema.safeParse({
        workspaceId: registration.data.workspaceId,
        generationId: request.headers.get(generationHeader),
        fileName: fileNames[0]
      });
      if (!event.success) return reject('invalid_document', 400);

      return {
        events: [
          {
            payload: event.data,
            matchers: [matcher(event.data.workspaceId)],
            idempotencyKey: eventId(event.data)
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => [matcher(ctx.auth.workspaceId.trim())])
  .build();

export const documentGenerated = SlateTrigger.create(spec, {
  key: 'document_generated',
  name: 'Document Generated'
})
  .triggerGroup(documentDeliveries)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['workspaceId', 'generationId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'document.generated',
    id: eventId(ctx.input),
    output: ctx.input
  }))
  .build();
