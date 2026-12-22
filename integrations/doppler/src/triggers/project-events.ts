import { createHash, randomBytes } from 'node:crypto';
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
import { DopplerClient } from '../lib/client';
import { spec } from '../spec';

const names = z.array(z.string()).nullish();
const project = z.object({ slug: z.string().nullish(), name: z.string().min(1) });
const delivery = z.object({
  type: z.string(),
  config: z.object({
    name: z.string(),
    environment: z.string().nullish()
  }),
  project,
  diff: z.object({ added: names, removed: names, updated: names }).nullish()
});
const eventSchema = z.object({
  id: z.string(),
  project: z.string(),
  config: z.string(),
  environment: z.string().nullable(),
  added: z.array(z.string()),
  removed: z.array(z.string()),
  updated: z.array(z.string())
});
const target = z.object({ project: z.string().min(1) });
const registration = target.extend({
  webhookId: z.string().min(1),
  secret: z.string().min(1)
});
const identifier = (name: string) => `doppler:project:${name}`;

const listAllConfigs = async (client: DopplerClient, name: string) => {
  const slugs: string[] = [];
  for (let page = 1; page <= 20; page++) {
    const { configs } = await client.listConfigs(name, { page, perPage: 100 });
    if (!configs?.length) return slugs;
    const fresh = configs
      .map(config => String(config.name))
      .filter(slug => !slugs.includes(slug));
    if (!fresh.length) return slugs;
    slugs.push(...fresh);
  }
  return slugs;
};

export const projectEvents = triggerGroup(spec, {
  key: 'project_events',
  name: 'Project Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const token = ctx.input.pageToken;
        if (token !== null && !/^[1-9]\d{0,3}$/.test(token))
          throw createApiServiceError('Invalid Doppler page token.');
        const page = Number(token ?? 1);
        const { projects } = await new DopplerClient(ctx.auth).listProjects({
          page,
          perPage: 20
        });
        const capped = page >= 25 && projects.length > 0;
        return {
          targets: projects.map(item => ({
            name: String(item.name),
            webhookTargetIdentifier: identifier(String(item.name)),
            webhookTargetPayload: { project: String(item.name) },
            metadata: { project: String(item.name) },
            targetOwnership: 'single_user' as const
          })),
          nextPageToken: projects.length && !capped ? String(page + 1) : null,
          isPartial: capped
        };
      },
      webhookRegister: async ctx => {
        const requested = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Doppler project target.'
        );
        if (ctx.input.webhookTargetIdentifier !== identifier(requested.project))
          throw createApiServiceError('The Doppler project target does not match.');
        const url = ctx.input.webhookUrl;
        if (!url.startsWith('https://'))
          throw createApiServiceError('Doppler webhooks require an HTTPS URL.');
        const client = new DopplerClient(ctx.auth);
        const configs = await listAllConfigs(client, requested.project);
        const secret = randomBytes(32).toString('hex');
        const created = await client.createWebhook(requested.project, {
          url,
          secret,
          enabledConfigs: configs,
          name: 'Secret change notifications'
        });
        let webhookId: string | undefined = created?.id && String(created.id);
        try {
          const webhooks = await client.listWebhooks(requested.project);
          const hook = webhooks.find(item =>
            created?.id ? item.id === created.id : item.url === url
          );
          webhookId = hook?.id ? String(hook.id) : webhookId;
          if (!webhookId)
            throw createApiServiceError('Doppler did not return the created webhook.');
          if (hook?.url !== url || hook?.hasSecret !== true)
            throw createApiServiceError(
              'Doppler did not create the requested signed webhook.'
            );
          if (hook.enabled === false) await client.enableWebhook(requested.project, webhookId);
        } catch (error) {
          if (webhookId) await client.deleteWebhook(requested.project, webhookId);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: webhookId,
          webhookRegistrationPayload: {
            project: requested.project,
            webhookId,
            secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Doppler webhook registration.'
        );
        const client = new DopplerClient(ctx.auth);
        try {
          await client.deleteWebhook(saved.project, saved.webhookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
          // Listing proves the project is still visible, so the webhook is really gone.
          const webhooks = await client.listWebhooks(saved.project);
          if (webhooks.some(item => item.id === saved.webhookId)) throw error;
        }
      }
    },
    process: async ctx => {
      const reject = (reason: string, status: number) =>
        skipWebhook(`doppler_webhook_${reason}`, { status });
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const raw = await request.text();
      const header = request.headers.get('x-doppler-signature') ?? '';
      if (
        !header.startsWith('sha256=') ||
        !verifyHmacSignature({
          signature: header.slice(7),
          secret: saved.data.secret,
          payload: raw,
          digest: 'hex'
        })
      )
        return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = delivery.safeParse(body);
      if (!parsed.success || parsed.data.type !== 'config.secrets.update')
        return skipWebhook('doppler_webhook_ignored', { status: 200 });
      if (parsed.data.project.name !== saved.data.project)
        return reject('project_mismatch', 401);
      // Doppler sends no delivery ID and identical changes repeat the same body.
      const id = createHash('sha256')
        .update(`${saved.data.webhookId}:${Math.floor(Date.now() / 600_000)}:${raw}`)
        .digest('hex');
      return {
        events: [
          {
            idempotencyKey: id,
            matchers: [],
            payload: {
              id,
              project: parsed.data.project.name,
              config: parsed.data.config.name,
              environment: parsed.data.config.environment ?? null,
              added: parsed.data.diff?.added ?? [],
              removed: parsed.data.diff?.removed ?? [],
              updated: parsed.data.diff?.updated ?? []
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const secretsUpdated = SlateTrigger.create(spec, {
  key: 'secrets_updated',
  name: 'Secrets Updated',
  description: 'Occurs when secrets are added, changed, or removed in a config.'
})
  .triggerGroup(projectEvents)
  .input(eventSchema)
  .output(eventSchema.omit({ id: true }))
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => {
    const { id, ...output } = input;
    return { type: 'config.secrets_updated', id, output };
  })
  .build();
