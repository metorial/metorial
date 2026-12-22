import { buildApiServiceError, createApiServiceError, createAuthenticatedAxios } from 'slates';
import { z } from 'zod';

const hookIdentitySchema = z.object({
  urn: z.string(),
  url: z.string(),
  description: z.string().nullable()
});
const hookFields =
  'urn url description enabled events subscriptions(first: 2) { nodes totalCount }';
const hookSchema = hookIdentitySchema.extend({
  enabled: z.boolean(),
  events: z.array(z.string()),
  subscriptions: z.object({ nodes: z.array(z.string()), totalCount: z.int().nonnegative() })
});
const mutationSchema = z.object({
  success: z.boolean(),
  code: z.string(),
  webhook: z.object({ urn: z.string() }).nullish()
});

export class BrandWebhookClient {
  private http: ReturnType<typeof createAuthenticatedAxios>;

  constructor(token: string) {
    if (!token.trim()) throw createApiServiceError('Provide a Brandfetch API key.');
    this.http = createAuthenticatedAxios({
      baseURL: 'https://graphql.brandfetch.io',
      allowAbsoluteUrls: false,
      authHeader: { value: `Bearer ${token}` },
      timeout: 30_000,
      maxRedirects: 0,
      // Avoid surfacing GraphQL request variables or partial secret-bearing responses.
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Brandfetch',
          reason: 'brandfetch_webhook_request_failed',
          operation: 'webhook request',
          extractMessage: () => 'Could not complete the webhook operation.',
          parent: {}
        })
    });
  }

  private async request<T>(
    query: string,
    variables: Record<string, unknown>,
    schema: z.ZodType<T>
  ) {
    const response = await this.http.post<unknown>('/', { query, variables });
    const result = z
      .object({ data: schema, errors: z.array(z.unknown()).optional() })
      .safeParse(response.data);
    if (!result.success || result.data.errors?.length) {
      throw createApiServiceError('Brandfetch returned an unsuccessful webhook response.');
    }
    return result.data.data;
  }

  private checkMutation(result: z.infer<typeof mutationSchema>) {
    if (result.success) return;
    const code = /^[a-z0-9_]{1,80}$/i.test(result.code) ? ` (${result.code})` : '';
    throw createApiServiceError(`Brandfetch rejected the webhook operation${code}.`);
  }

  async createWebhook(url: string, events: readonly string[], description: string) {
    const { createWebhook } = await this.request(
      `mutation CreateWebhook($input: CreateWebhookInput!) {
        createWebhook(input: $input) { code success webhook { urn } }
      }`,
      { input: { url, events, description } },
      z.object({ createWebhook: mutationSchema })
    );
    this.checkMutation(createWebhook);
    const urn = createWebhook.webhook?.urn;
    if (!urn)
      throw createApiServiceError('Brandfetch did not return the created webhook URN.');
    return urn;
  }

  async subscribeWebhook(webhook: string, brandUrn: string) {
    const { addWebhookSubscriptions } = await this.request(
      `mutation Subscribe($webhook: URN!, $subscriptions: [URN!]!) {
        addWebhookSubscriptions(webhook: $webhook, subscriptions: $subscriptions) {
          code success webhook { urn }
        }
      }`,
      { webhook, subscriptions: [brandUrn] },
      z.object({ addWebhookSubscriptions: mutationSchema })
    );
    this.checkMutation(addWebhookSubscriptions);
    if (addWebhookSubscriptions.webhook?.urn !== webhook) {
      throw createApiServiceError(
        'Brandfetch did not confirm the requested webhook subscription.'
      );
    }
  }

  async getWebhook(webhook: string) {
    return (
      await this.request(
        `query Webhook($webhook: URN!) { webhook(webhook: $webhook) { ${hookFields} secret } }`,
        { webhook },
        z.object({ webhook: hookSchema.extend({ secret: z.string() }).nullable() })
      )
    ).webhook;
  }

  async listWebhookIdentities() {
    const { webhooks } = await this.request(
      'query Webhooks { webhooks(first: 100) { nodes { urn url description } pageInfo { hasNextPage } } }',
      {},
      z.object({
        webhooks: z.object({
          nodes: z.array(hookIdentitySchema).max(100),
          pageInfo: z.object({ hasNextPage: z.boolean() })
        })
      })
    );
    if (webhooks.pageInfo.hasNextPage) {
      throw createApiServiceError('Brandfetch returned an incomplete webhook listing.');
    }
    return webhooks.nodes;
  }

  async confirmsWebhookAbsent(urn: string) {
    return !(await this.listWebhookIdentities()).some(hook => hook.urn === urn);
  }

  async deleteWebhook(webhook: string) {
    const { deleteWebhook } = await this.request(
      'mutation DeleteWebhook($webhook: URN!) { deleteWebhook(webhook: $webhook) { code success } }',
      { webhook },
      z.object({ deleteWebhook: mutationSchema })
    );
    this.checkMutation(deleteWebhook);
  }
}
