import { createApiServiceError, parseWithServiceError } from 'slates';
import { z } from 'zod';
import type { PersonaClient } from '../lib/client';

const webhookId = z.string().regex(/^wbh_[A-Za-z0-9_-]+$/);
const target = z.object({ environmentId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
const secret = z.string().regex(/^wbhsec_[A-Za-z0-9_-]+$/);
const idResponse = z.object({ data: z.object({ type: z.literal('webhook'), id: webhookId }) });
const signingResponse = z.object({
  data: z.object({
    attributes: z.object({ secret: z.unknown().optional(), secrets: z.unknown().optional() })
  })
});
const signingSecrets = z.array(
  z.object({ value: secret, 'expires-at': z.iso.datetime({ offset: true }).nullable() })
);
const listResponse = z.object({
  data: z.array(
    idResponse.shape.data.extend({
      attributes: z.object({ status: z.string().min(1) })
    })
  ),
  links: z.object({ next: z.string().min(1).nullable() })
});
const archivedResponse = z.object({
  data: idResponse.shape.data.extend({
    attributes: z.object({ status: z.literal('archived') })
  })
});

export const environment = (response: { environmentId?: string }) =>
  parseWithServiceError(target, response, 'Persona did not identify the API key environment.');
export const assertEnvironment = (response: { environmentId?: string }, expected: string) => {
  if (environment(response).environmentId !== expected) {
    throw createApiServiceError('The Persona webhook belongs to another environment.');
  }
};

export const getSigningSecret = (body: unknown) => {
  const credentials = signingResponse.safeParse(body);
  if (credentials.success) {
    const attrs = credentials.data.data.attributes;
    if (attrs.secrets === undefined) {
      const legacy = secret.safeParse(attrs.secret);
      if (legacy.success) return legacy.data;
    } else {
      const parsed = signingSecrets.safeParse(attrs.secrets);
      if (parsed.success) {
        const active = parsed.data.filter(entry => entry['expires-at'] === null);
        const [current] = active;
        if (active.length === 1 && current) return current.value;
      }
    }
  }
  throw createApiServiceError('Persona did not return one active webhook signing credential.');
};

export const archive = async (client: PersonaClient, id: string, environmentId: string) => {
  const result = await client.changeWebhookStatus(id, 'archive');
  assertEnvironment(result, environmentId);
  const hook = parseWithServiceError(
    archivedResponse,
    result.body,
    'Persona did not archive the webhook.'
  );
  if (hook.data.id !== id)
    throw createApiServiceError('Persona archived an unexpected webhook.');
};

async function* webhookPages(client: PersonaClient, environmentId: string) {
  let after: string | undefined;
  const seen = new Set<string>();
  const origin = 'https://api.withpersona.com';
  for (let page = 0; page < 10; page++) {
    const result = await client.listWebhookStatus(100, after);
    assertEnvironment(result, environmentId);
    const list = parseWithServiceError(
      listResponse,
      result.body,
      'Persona returned an invalid webhook list.'
    );
    yield list.data;
    if (!list.links.next) return;
    let next: URL;
    try {
      next = new URL(list.links.next, `${origin}/api/v1/webhooks`);
    } catch {
      throw createApiServiceError('Persona returned invalid webhook pagination.');
    }
    const cursor = webhookId.safeParse(next.searchParams.get('page[after]'));
    if (
      next.origin !== origin ||
      next.pathname !== '/api/v1/webhooks' ||
      !cursor.success ||
      seen.has(cursor.data)
    ) {
      throw createApiServiceError('Persona returned invalid webhook pagination.');
    }
    after = cursor.data;
    seen.add(after);
  }
  throw createApiServiceError('Persona webhook list exceeded the reconciliation page limit.');
}

export const confirmedRemoved = async (
  client: PersonaClient,
  id: string,
  environmentId: string
) => {
  for await (const page of webhookPages(client, environmentId)) {
    const hook = page.find(item => item.id === id);
    if (hook) return hook.attributes.status === 'archived';
  }
  return true;
};
