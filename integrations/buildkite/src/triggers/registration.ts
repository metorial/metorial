import { randomBytes } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  type SlateWebhookTarget
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';

export const hookEvents = ['build.scheduled', 'build.running', 'build.finished'] as const;
const uuid = z.uuid();
const slug = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const targetSchema = z.object({
  organizationId: uuid,
  organizationSlug: slug,
  pipelineId: uuid,
  pipelineSlug: slug
});
const orgSchema = z.object({ id: uuid, slug });
const pipelineSchema = z.object({
  id: uuid,
  slug,
  name: z.string().min(1),
  archived_at: z.string().nullish()
});
export const registrationSchema = targetSchema.extend({
  serviceId: uuid,
  secret: z.string().min(1)
});
export const targetIdentifier = (target: z.infer<typeof targetSchema>) =>
  JSON.stringify([target.organizationId, target.pipelineId]);

const budget = 50;
const pageSchema = z.object({
  orgPage: z.number().int().min(1).max(budget),
  orgIndex: z.number().int().min(0).max(99),
  pipelinePage: z.number().int().min(1).max(budget),
  steps: z.number().int().min(1).max(budget)
});
const servicesSchema = z.object({
  items: z.array(z.object({ id: uuid })),
  links: z.object({ next: z.string().nullish() })
});
const organizationClient = (token: string, organizationSlug: string) =>
  new Client({ token, organizationSlug });
const permissionDenied = (error: unknown) =>
  [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);

export async function listTargets(
  token: string,
  pageToken: unknown,
  warn: (entry: object) => void
) {
  const page =
    pageToken == null
      ? { orgPage: 1, orgIndex: 0, pipelinePage: 1, steps: 1 }
      : parseWithServiceError(pageSchema, pageToken, 'Invalid Buildkite webhook target page.');
  const client = new Client({ token });
  const organizations = parseWithServiceError(
    z.array(orgSchema).max(100),
    await client.listOrganizations({ page: page.orgPage, perPage: 100 }),
    'Buildkite returned an invalid organization list.'
  );
  const orgNext = client.pagination.nextPage;
  if (orgNext !== null && orgNext !== page.orgPage + 1)
    throw createApiServiceError('Buildkite returned an unexpected organization page.');
  const org = organizations[page.orgIndex];
  const targets: SlateWebhookTarget[] = [];
  let pipelineNext: number | null = null;
  if (org) {
    const orgClient = organizationClient(token, org.slug);
    try {
      // Organization membership itself does not grant notification service access.
      if (page.pipelinePage === 1) {
        parseWithServiceError(
          servicesSchema,
          await orgClient.listNotificationServices(undefined, 1),
          'Buildkite returned an invalid services list.'
        );
      }
      const pipelines = parseWithServiceError(
        z.array(pipelineSchema),
        await orgClient.listPipelines({ page: page.pipelinePage, perPage: 100 }),
        'Buildkite returned an invalid pipeline list.'
      );
      pipelineNext = orgClient.pagination.nextPage;
      if (pipelineNext !== null && pipelineNext !== page.pipelinePage + 1)
        throw createApiServiceError('Buildkite returned an unexpected pipeline page.');
      const seen = new Set<string>();
      for (const pipeline of pipelines) {
        if (pipeline.archived_at || seen.has(pipeline.id)) continue;
        seen.add(pipeline.id);
        const target = {
          organizationId: org.id,
          organizationSlug: org.slug,
          pipelineId: pipeline.id,
          pipelineSlug: pipeline.slug
        };
        targets.push({
          webhookTargetIdentifier: targetIdentifier(target),
          webhookTargetPayload: target,
          metadata: target,
          name: `${org.slug} / ${pipeline.name}`,
          targetOwnership: 'multi_user'
        });
      }
    } catch (error) {
      if (!permissionDenied(error)) throw error;
    }
  }
  const next =
    pipelineNext !== null
      ? { ...page, pipelinePage: pipelineNext }
      : page.orgIndex + 1 < organizations.length
        ? { ...page, orgIndex: page.orgIndex + 1, pipelinePage: 1 }
        : orgNext === null
          ? null
          : { ...page, orgPage: orgNext, orgIndex: 0, pipelinePage: 1 };
  const isPartial = next !== null && page.steps === budget;
  if (isPartial)
    warn({
      reason: 'buildkite_webhook_discovery_limit',
      message: 'Stopped scanning organizations and pipelines after 50 discovery steps.'
    });
  return {
    targets,
    nextPageToken: next && !isPartial ? { ...next, steps: page.steps + 1 } : null,
    isPartial
  };
}

async function removeService(client: Client, serviceId: string) {
  try {
    await client.deleteNotificationService(serviceId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    const cursors = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const services = parseWithServiceError(
        servicesSchema,
        await client.listNotificationServices(after),
        'Buildkite returned an invalid services list.'
      );
      if (services.items.some(item => item.id === serviceId)) throw error;
      if (!services.links.next) return;
      // Use only the cursor; never send credentials to a provider-supplied link.
      const url = z.url().safeParse(services.links.next);
      if (!url.success) throw error;
      after = new URL(url.data).searchParams.get('after') ?? undefined;
      if (!after) throw error;
      assertNewPageToken(cursors, after, () =>
        createApiServiceError('Buildkite repeated a service cursor.')
      );
    }
    throw error;
  }
}

export async function registerHook(
  token: string,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
  }
) {
  const target = parseWithServiceError(
    targetSchema,
    input.webhookTargetPayload,
    'Invalid Buildkite webhook target.'
  );
  if (input.webhookTargetIdentifier !== targetIdentifier(target))
    throw createApiServiceError(
      'Buildkite pipeline does not match the selected webhook target.'
    );
  const url = z.url().safeParse(input.webhookUrl);
  if (!url.success || new URL(url.data).protocol !== 'https:')
    throw createApiServiceError('Buildkite webhooks require an HTTPS receive URL.');
  const client = organizationClient(token, target.organizationSlug);
  const org = parseWithServiceError(
    orgSchema,
    await client.getOrganization(),
    'Buildkite returned an invalid organization.'
  );
  if (org.id !== target.organizationId)
    throw createApiServiceError('The Buildkite organization identity changed.');
  const pipeline = parseWithServiceError(
    pipelineSchema,
    await client.getPipeline(target.pipelineSlug),
    'Buildkite returned an invalid pipeline.'
  );
  if (pipeline.id !== target.pipelineId)
    throw createApiServiceError('The Buildkite pipeline identity changed.');
  if (pipeline.archived_at)
    throw createApiServiceError(
      'Archived Buildkite pipelines cannot register build notifications.'
    );
  const secret = randomBytes(32).toString('hex');
  const response = await client.createNotificationService({
    provider: 'webhook',
    description: 'Pipeline build events',
    scope: 'some_projects',
    scope_uuids: [target.pipelineId],
    settings: {
      url: url.data,
      version: 3,
      token: secret,
      token_mode: 'signature',
      events: hookEvents,
      tls_verify: true
    }
  });
  const serviceId = z.object({ id: uuid }).safeParse(response);
  const service = z
    .object({
      enabled: z.literal(true),
      scope: z.literal('some_projects'),
      scope_uuids: z.tuple([z.literal(target.pipelineId)]),
      provider: z.object({ id: z.literal('webhook') }),
      branch_configuration: z.literal(''),
      settings: z.object({
        url: z.literal(url.data),
        version: z.literal(3),
        token_mode: z.literal('signature'),
        tls_verify: z.literal(true),
        token: z.literal(secret),
        events: z.array(z.string())
      })
    })
    .safeParse(response);
  if (
    !serviceId.success ||
    !service.success ||
    service.data.settings.events.length !== hookEvents.length ||
    !hookEvents.every(event => service.data.settings.events.includes(event))
  ) {
    if (serviceId.success) await removeService(client, serviceId.data.id);
    throw createApiServiceError('Buildkite returned an unexpected webhook configuration.');
  }
  return {
    webhookRegistrationIdentifier: serviceId.data.id,
    webhookRegistrationPayload: { ...target, serviceId: serviceId.data.id, secret }
  };
}

export async function unregisterHook(token: string, payload: unknown) {
  const saved = parseWithServiceError(
    registrationSchema,
    payload,
    'Invalid saved Buildkite webhook.'
  );
  const client = organizationClient(token, saved.organizationSlug);
  const org = parseWithServiceError(
    orgSchema,
    await client.getOrganization(),
    'Buildkite returned an invalid organization.'
  );
  if (org.id !== saved.organizationId)
    throw createApiServiceError('The Buildkite organization identity changed.');
  // Services outlive pipelines, so only re-resolve the organization for removal.
  await removeService(client, saved.serviceId);
}
