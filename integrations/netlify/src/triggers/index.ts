import { createHash } from 'node:crypto';
import {
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup,
  verifyHmacSignature
} from '@slates/provider';
import { z } from 'zod';
import { spec } from '../spec';
import {
  events,
  listTargets,
  register,
  registrationSchema,
  siteIdSchema,
  unregister
} from './registration';

let eventNames = z.enum(events);
let deploySchema = z.object({
  id: z.string().min(1).max(128),
  site_id: siteIdSchema,
  state: z.string().min(1),
  name: z.string().nullish(),
  context: z.string().nullish(),
  branch: z.string().nullish(),
  commit_ref: z.string().nullish(),
  error_message: z.string().nullish(),
  admin_url: z.string().nullish(),
  deploy_ssl_url: z.string().nullish(),
  created_at: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }),
  published_at: z.iso.datetime({ offset: true }).nullish()
});
let eventSchema = z.object({ event: eventNames, deploy: deploySchema });
let claimsSchema = z.object({
  iss: z.literal('netlify'),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  exp: z.number().optional(),
  nbf: z.number().optional()
});
let headerSchema = z.object({ alg: z.literal('HS256'), crit: z.never().optional() });
let eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.deploy.site_id}:${event.deploy.id}:${event.event}`;

export let deployEvents = triggerGroup(spec, {
  key: 'deploy_events',
  name: 'Deploy Events',
  description: 'Receives deploy success and failure notifications from Netlify sites.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: listTargets,
      webhookRegister: register,
      webhookUnregister: unregister
    },
    process: async ctx => {
      let reject = (
        reason: string,
        status: number,
        message: string,
        headers?: Record<string, string>
      ) => {
        let code = `netlify_webhook_${reason}`;
        ctx.warn({ reason: code, message });
        return skipWebhook(code, { status, body: message, headers });
      };
      let saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500, 'Invalid saved webhook.');
      let { request } = ctx.input;
      if (request.method !== 'POST')
        return reject('method_invalid', 405, 'Expected POST.', { Allow: 'POST' });
      let jws = request.headers.get('X-Webhook-Signature') ?? '';
      let bytes = new Uint8Array(await request.arrayBuffer());
      let invalidSignature = () =>
        reject('signature_invalid', 401, 'Invalid webhook signature.');
      if (!/^[\w-]{1,2048}\.[\w-]{1,4096}\.[\w-]{43}$/.test(jws)) return invalidSignature();
      let [header, claims, encoded] = jws.split('.');
      if (!header || !claims || !encoded) return invalidSignature();
      let signature = Buffer.from(encoded, 'base64url');
      if (signature.toString('base64url') !== encoded) return invalidSignature();
      let event = events.find(event =>
        verifyHmacSignature({
          secret: saved.data.hooks[event].secret,
          payload: `${header}.${claims}`,
          signature: signature.toString('base64'),
          digest: 'base64'
        })
      );
      if (!event) return invalidSignature();

      let decoder = new TextDecoder('utf-8', { fatal: true });
      try {
        if (
          !headerSchema.safeParse(JSON.parse(decoder.decode(Buffer.from(header, 'base64url'))))
            .success
        )
          return invalidSignature();
        let decoded = claimsSchema.safeParse(
          JSON.parse(decoder.decode(Buffer.from(claims, 'base64url')))
        );
        if (
          !decoded.success ||
          !timingSafeStringEqual(
            createHash('sha256').update(bytes).digest('hex'),
            decoded.data.sha256
          )
        )
          return invalidSignature();
        let now = Date.now() / 1000;
        if (
          (decoded.data.exp !== undefined && now >= decoded.data.exp) ||
          (decoded.data.nbf !== undefined && now < decoded.data.nbf)
        )
          return invalidSignature();
      } catch {
        return invalidSignature();
      }

      let body: unknown;
      try {
        body = JSON.parse(decoder.decode(bytes));
      } catch {
        return reject('json_invalid', 400, 'Invalid JSON body.');
      }
      let deploy = deploySchema.safeParse(body);
      if (!deploy.success) return reject('payload_invalid', 400, 'Invalid deploy payload.');
      if (deploy.data.site_id !== saved.data.siteId)
        return reject('identity_mismatch', 403, 'Deploy belongs to a different Netlify site.');
      if (event === 'deploy_created' && deploy.data.state !== 'ready') {
        return reject('event_unsupported', 200, 'The deployment is not ready.');
      }
      let payload = { event, deploy: deploy.data };
      // Automatic routing uses the verified site subscription, not payload matchers.
      return {
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [] }],
        response: { status: 204, body: null }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

let outputSchema = z.object({
  siteId: z.string(),
  deployId: z.string(),
  siteName: z.string().nullable(),
  state: z.string(),
  context: z.string().nullable(),
  branch: z.string().nullable(),
  commitRef: z.string().nullable(),
  errorMessage: z.string().nullable(),
  adminUrl: z.string().nullable(),
  deployUrl: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  publishedAt: z.string().nullable()
});
let declare = (
  event: z.infer<typeof eventNames>,
  key: string,
  name: string,
  description: string
) => {
  let inputSchema = eventSchema.extend({ event: z.literal(event) });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(deployEvents)
    .input(inputSchema)
    .output(outputSchema)
    .eventAttributes(['siteId', 'deployId', 'state', 'context', 'branch'])
    .matches(payload => inputSchema.safeParse(payload).success)
    .map(async ({ input }) => {
      let { deploy } = input;
      return {
        type: event === 'deploy_created' ? 'deploy.succeeded' : 'deploy.failed',
        id: eventId(input),
        output: {
          siteId: deploy.site_id,
          deployId: deploy.id,
          siteName: deploy.name ?? null,
          state: deploy.state,
          context: deploy.context ?? null,
          branch: deploy.branch ?? null,
          commitRef: deploy.commit_ref ?? null,
          errorMessage: deploy.error_message ?? null,
          adminUrl: deploy.admin_url ?? null,
          deployUrl: deploy.deploy_ssl_url ?? null,
          createdAt: deploy.created_at,
          updatedAt: deploy.updated_at,
          publishedAt: deploy.published_at ?? null
        }
      };
    })
    .build();
};

export let deploySucceeded = declare(
  'deploy_created',
  'deploy_succeeded',
  'Deploy Succeeded',
  'A site deploy finished and is ready.'
);
export let deployFailed = declare(
  'deploy_failed',
  'deploy_failed',
  'Deploy Failed',
  'A site deploy did not complete successfully.'
);
