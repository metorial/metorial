import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { ExperimentationClient } from '../lib/client';
import { spec } from '../spec';

const projectId = z.number().int().positive();
const registrationSchema = z.object({
  projectId: projectId.describe('Numeric ID of the Feature Experimentation project.'),
  signingSecret: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .describe('Secret token shown after saving the webhook.')
});
const identity = (id: number) => ({ projectId: id });
const envelope = z.object({
  project_id: projectId,
  timestamp: z.number().int().nonnegative().max(253402300799),
  event: z.string().min(1),
  data: z.unknown()
});
const wrappedEnvelope = z.object({ method: z.literal('post'), body: envelope });
const datafile = z.object({
  revision: z.number().int().nonnegative(),
  origin_url: z.url(),
  cdn_url: z.url(),
  environment: z.string().min(1)
});
const datafileType = 'project.datafile_updated';
const datafileOutput = z.object({
  projectId,
  occurredAt: z.iso.datetime(),
  revision: z.number().int().nonnegative(),
  originUrl: z.url(),
  cdnUrl: z.url(),
  environment: z.string()
});
const datafileEvent = datafileOutput.extend({
  event: z.literal(datafileType),
  id: z.string()
});
const projectPage = z.array(z.object({ id: projectId }));
const timestamp = (seconds: number) => new Date(seconds * 1000).toISOString();

export const featureProjectEvents = triggerGroup(spec, {
  key: 'feature_project_events',
  name: 'Feature Experimentation Project Events',
  description: 'Receive signed notifications when a project datafile is updated.',
  eventSchema: datafileEvent
})
  .routingMatchers(async ({ auth }) => {
    if (!auth.experimentation) return [];
    const client = new ExperimentationClient(auth.token);
    const ids = new Set<number>();
    for (let page = 1; page <= 20; page++) {
      const projects = parseWithServiceError(
        projectPage,
        await client.listProjects({ page, per_page: 25 }),
        'Optimizely returned an invalid project list.'
      );
      for (const project of projects) ids.add(project.id);
      if (projects.length < 25) return [...ids].map(identity);
    }
    throw createApiServiceError(
      'Optimizely returned too many project pages to verify routing.'
    );
  })
  .webhook({
    manualRegistration: {
      userConfigSchema: registrationSchema,
      fullConfigSchema: registrationSchema,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            'In your Feature Experimentation project, open **Settings → Webhooks**.',
            `Create a webhook for \`${input.webhookUrl}\`. Select **Default** payload format and only **Datafile Updated**.`,
            'Configuration and change approval webhook events are not supported.',
            'Save the webhook and copy the secret token displayed once. Enter the project ID and secret here before testing the URL or sending any events; the endpoint does not accept requests until setup is complete.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        return {
          webhookRegistrationPayload: parseWithServiceError(
            registrationSchema,
            input.userWebhookRegistrationPayload,
            'Enter a valid Feature Experimentation Project ID and webhook signing secret.'
          )
        };
      }
    },
    async process(ctx) {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `optimizely_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '', headers });
      };
      const { request, webhookRegistrationPayload } = ctx.input;
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const body = new Uint8Array(await request.arrayBuffer());
      const signature = request.headers.get('x-hub-signature');
      if (
        !signature ||
        !/^sha1=[a-f0-9]{40}$/.test(signature) ||
        !verifyHmacSignature({
          algorithm: 'sha1',
          digest: 'hex',
          prefix: 'sha1=',
          secret: saved.data.signingSecret,
          payload: body,
          signature
        })
      )
        return reject('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return reject('body_invalid', 400);
      }
      const wrapped = wrappedEnvelope.safeParse(raw);
      const parsed = envelope.safeParse(wrapped.success ? wrapped.data.body : raw);
      if (!parsed.success) return reject('envelope_invalid', 400);
      const event = parsed.data;
      if (event.project_id !== saved.data.projectId) return reject('project_mismatch', 403);
      // Optimizely does not publish a replay cutoff. Bound replays to the runtime's
      // deduplication period, with five minutes of future clock skew.
      const age = Math.floor(Date.now() / 1000) - event.timestamp;
      if (age >= 86_400 || age < -300) return reject('timestamp_outside_window', 401);
      // Project visibility does not authorize access to entity-level changes or approvals.
      if (event.event !== datafileType) return reject('event_unsupported', 200);
      const data = datafile.safeParse(event.data);
      if (!data.success) return reject('datafile_invalid', 400);
      const { environment, revision, origin_url, cdn_url } = data.data;
      const id = JSON.stringify([datafileType, event.project_id, environment, revision]);
      return {
        events: [
          {
            payload: {
              id,
              event: datafileType,
              projectId: event.project_id,
              occurredAt: timestamp(event.timestamp),
              environment,
              revision,
              originUrl: origin_url,
              cdnUrl: cdn_url
            },
            matchers: [identity(event.project_id)],
            idempotencyKey: id
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .build();

export const datafileUpdated = SlateTrigger.create(spec, {
  key: 'datafile_updated',
  name: 'Datafile Updated',
  description: 'A new Feature Experimentation datafile revision was published.'
})
  .triggerGroup(featureProjectEvents)
  .input(datafileEvent)
  .output(datafileOutput)
  .eventAttributes(['projectId', 'environment'])
  .matches(payload => datafileEvent.safeParse(payload).success)
  .map(async ({ input: { event: type, id, ...output } }) => ({ type, id, output }))
  .build();
