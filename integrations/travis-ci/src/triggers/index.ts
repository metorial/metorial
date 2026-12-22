import { createPublicKey, verify } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { hostedBaseUrl, legacyBaseUrl, normalizeBaseUrl, TravisCIClient } from '../lib/client';
import { spec } from '../spec';

const id = z.number().int().positive();
const repoSchema = z.object({
  repositoryId: id.describe(
    'Travis CI repository ID. Use Get Repository in Travis CI to find this ID.'
  )
});
const registrationSchema = repoSchema.extend({ publicKey: z.string().min(1) });
const signatureConfig = z.object({
  config: z.object({
    notifications: z.object({ webhook: z.object({ public_key: z.string().min(1) }) })
  })
});
const eventSchema = z.object({
  id: z.string().min(1),
  buildId: id,
  buildNumber: z.string().min(1),
  repositoryId: id,
  repository: z.string().min(1),
  state: z.string().min(1),
  branch: z.string().nullable(),
  commit: z.string().nullable(),
  finishedAt: z.iso.datetime({ offset: true }),
  url: z.string()
});
const bodySchema = z.object({
  id,
  number: z.string().min(1),
  state: z.string().min(1),
  repository: z.object({ id, name: z.string().min(1), owner_name: z.string().min(1) }),
  branch: z.string().nullish(),
  commit: z.string().nullish(),
  finished_at: eventSchema.shape.finishedAt.nullish(),
  build_url: z.string()
});
const repositoryPage = z.object({
  repositories: z.array(z.object({ id })),
  '@pagination': z.object({
    is_last: z.boolean(),
    next: z.object({ offset: z.number().int().positive() }).nullish()
  })
});
const matcher = (repositoryId: number) => ({ instance: hostedBaseUrl, repositoryId });
const windowMs = 24 * 60 * 60_000;

async function fetchHostedWebhookPublicKey() {
  let data: unknown;
  try {
    data = await TravisCIClient.getHostedWebhookConfig();
  } catch {
    throw createApiServiceError(
      'Could not read the public Travis CI webhook signing key. Retry setup.',
      {
        reason: 'travis_ci_webhook_config_unavailable'
      }
    );
  }
  const config = parseWithServiceError(
    signatureConfig,
    data,
    'Travis CI returned an invalid webhook signing configuration.'
  );
  try {
    const key = createPublicKey(config.config.notifications.webhook.public_key);
    if (key.asymmetricKeyType === 'rsa')
      return key.export({ type: 'spki', format: 'pem' }).toString();
  } catch {
    // Fail setup rather than accepting a key that cannot verify real deliveries.
  }
  throw createApiServiceError('Travis CI did not publish a valid RSA webhook signing key.');
}

export const buildEvents = triggerGroup(spec, {
  key: 'build_events',
  name: 'Travis CI Build Events',
  description: 'Receive final build results from a Travis CI cloud repository.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: repoSchema,
      fullConfigSchema: registrationSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use a Travis CI cloud connection with access to the repository and permission to edit its `.travis.yml`.',
          'Enter the Travis CI repository ID and finish this setup before committing the notification URL. The URL does not accept notifications before setup is finished.',
          'Add the URL to `notifications.webhooks.urls` in the repository’s `.travis.yml` (preserve any existing settings):',
          [
            '```yaml',
            'notifications:',
            '  webhooks:',
            '    urls:',
            `      - ${JSON.stringify(ctx.input.webhookUrl)}`,
            '    on_success: always',
            '    on_failure: always',
            '    on_cancel: always',
            '    on_error: always',
            '    on_start: never',
            '```'
          ].join('\n'),
          'Run a build to send a result. Remove the URL from `.travis.yml` when you no longer want notifications.'
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => ({
        webhookRegistrationPayload: {
          ...parseWithServiceError(
            repoSchema,
            {
              ...ctx.input.partialWebhookRegistrationPayload,
              ...ctx.input.userWebhookRegistrationPayload
            },
            'Enter a valid Travis CI repository ID.'
          ),
          publicKey: await fetchHostedWebhookPublicKey()
        }
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (status: number, code: string, body: string) => {
        const reason = `travis_ci_webhook_${code}`;
        if (status >= 400) ctx.warn({ reason, message: body });
        else ctx.info({ reason, message: body });
        return skipWebhook(reason, {
          status,
          body,
          ...(status === 405 && { headers: { Allow: 'POST' } })
        });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip(500, 'registration_invalid', 'Invalid registration.');
      let publicKey: ReturnType<typeof createPublicKey>;
      try {
        publicKey = createPublicKey(saved.data.publicKey);
        if (publicKey.asymmetricKeyType !== 'rsa')
          return skip(500, 'registration_invalid', 'Invalid Travis CI public key.');
      } catch {
        return skip(500, 'registration_invalid', 'Invalid Travis CI public key.');
      }
      if (request.method !== 'POST') return skip(405, 'method_not_allowed', 'POST required.');
      if (
        request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
        'application/x-www-form-urlencoded'
      )
        return skip(
          400,
          'content_type_invalid',
          'Expected a form-encoded Travis CI notification.'
        );
      const signature = request.headers.get('signature');
      if (!signature || signature.length > 2048 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature))
        return skip(401, 'signature_invalid', 'Invalid Travis CI signature.');
      let values: string[];
      try {
        const raw = await request.arrayBuffer();
        values = new URLSearchParams(
          new TextDecoder('utf-8', { fatal: true }).decode(raw)
        ).getAll('payload');
      } catch {
        return skip(400, 'form_invalid', 'Invalid Travis CI notification form.');
      }
      const payload = values[0];
      if (values.length !== 1 || !payload)
        return skip(400, 'form_invalid', 'Expected exactly one Travis CI payload field.');
      let verified = false;
      try {
        // Travis CI signs the decoded JSON field, not the surrounding form body.
        verified = verify(
          'RSA-SHA1',
          Buffer.from(payload),
          publicKey,
          Buffer.from(signature, 'base64')
        );
      } catch {
        return skip(401, 'signature_invalid', 'Could not verify the Travis CI signature.');
      }
      if (!verified) return skip(401, 'signature_invalid', 'Invalid Travis CI signature.');
      let body: unknown;
      try {
        body = JSON.parse(payload);
      } catch {
        return skip(400, 'json_invalid', 'Invalid webhook JSON.');
      }
      const build = bodySchema.safeParse(body);
      if (!build.success)
        return skip(400, 'payload_invalid', 'Invalid Travis CI build payload.');
      const data = build.data;
      const repository = `${data.repository.owner_name}/${data.repository.name}`;
      if (
        data.repository.id !== saved.data.repositoryId ||
        request.headers.get('travis-repo-slug')?.toLowerCase() !== repository.toLowerCase()
      )
        return skip(403, 'repository_mismatch', 'Travis CI repository does not match.');
      if (!data.finished_at)
        return skip(
          200,
          'event_unsupported',
          'This notification does not report a finished build.'
        );
      const finishedMs = Date.parse(data.finished_at);
      const now = Date.now();
      if (finishedMs < now - windowMs || finishedMs > now + 300_000)
        return skip(
          401,
          'completion_stale',
          'The signed completion time is outside the accepted delivery window.'
        );
      const eventId = JSON.stringify([data.id, finishedMs]);
      return {
        events: [
          {
            matchers: [matcher(data.repository.id)],
            idempotencyKey: eventId,
            payload: {
              id: eventId,
              buildId: data.id,
              buildNumber: data.number,
              repositoryId: data.repository.id,
              repository,
              state: data.state,
              branch: data.branch ?? null,
              commit: data.commit ?? null,
              finishedAt: data.finished_at,
              url: data.build_url
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const baseUrl = normalizeBaseUrl(ctx.auth.baseUrl ?? legacyBaseUrl(ctx.config));
    if (baseUrl !== hostedBaseUrl) return [];
    const client = new TravisCIClient({ token: ctx.auth.token, baseUrl });
    const ids = new Set<number>();
    let offset = 0;
    for (let page = 0; page < 10; page++) {
      const response = parseWithServiceError(
        repositoryPage,
        await client.listRepositories({ active: true, limit: 100, offset, sortBy: 'id' }),
        'Travis CI returned an invalid repository page.'
      );
      for (const repo of response.repositories) ids.add(repo.id);
      if (response['@pagination'].is_last) return [...ids].map(matcher);
      const next = response['@pagination'].next?.offset;
      if (next === undefined || next <= offset)
        throw createApiServiceError('Travis CI returned an invalid next repository offset.');
      offset = next;
    }
    ctx.warn({
      reason: 'travis_ci_webhook_discovery_limit',
      message: 'Only the first ten Travis CI repository pages were checked.'
    });
    return [...ids].map(matcher);
  })
  .build();

export const buildFinished = SlateTrigger.create(spec, {
  key: 'build_finished',
  name: 'Build Finished',
  description:
    'Receive final Travis CI build results, including success, failure, cancellation, and errors.'
})
  .triggerGroup(buildEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['repositoryId', 'buildId', 'state', 'branch'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({ type: 'build.finished', id: ctx.input.id, output: ctx.input }))
  .build();
