import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  createAuthenticatedAxios,
  getUpstreamErrorStatus,
  parseWithServiceError
} from 'slates';
import { z } from 'zod';
import { errorAdapter, type TokenType } from '../lib/api';

const pageSize = 250;
export const hookPath = '/v4/outgoing-webhook-integrations';
export const receiverTokenParam = 'receiver_token';
export const teamIdSchema = z.string().regex(/^t\d+$/);
const hookIdSchema = z.string().regex(/^\d+$/);
export const familySchema = z.enum(['incident_change', 'on_call_change']);
export type Family = z.infer<typeof familySchema>;
const targetSchema = z.object({ teamId: teamIdSchema });
const secretSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const registrationSchema = targetSchema.extend({
  hookId: hookIdSchema,
  secret: secretSchema,
  family: familySchema,
  url: z.string().url()
});
const teamSchema = z.object({ id: teamIdSchema, attributes: z.object({ name: z.string() }) });
const teamsPage = z.object({
  data: z.array(teamSchema),
  pagination: z.object({ next: z.string().nullable() })
});
const hookSchema = z.object({
  data: z.object({
    id: hookIdSchema,
    type: z.literal('outgoing_webhook'),
    attributes: z.looseObject({
      url: z.string(),
      team_id: teamIdSchema,
      trigger_type: familySchema,
      paused: z.boolean()
    }),
    relationships: z.object({
      custom_webhook_template: z.object({ data: z.null() })
    })
  })
});
const toggles = {
  on_incident_started: true,
  on_incident_acknowledged: true,
  on_incident_resolved: true,
  on_incident_reopened: true,
  on_incident_comment: true,
  notify_alongside_primary_responder: false
};
const failure = (message: string) => createApiServiceError(message);
const parse = <T extends z.ZodType>(schema: T, value: unknown, what: string) =>
  parseWithServiceError(schema, value, `Invalid Better Stack ${what}.`);

export class OutgoingWebhookClient {
  private teams;
  private incidents;
  constructor(auth: { token: string; tokenType?: TokenType }) {
    if (auth.tokenType === 'telemetry')
      throw failure('Outgoing webhooks require an Incidents or Global API token.');
    const options = {
      authHeader: { value: `Bearer ${auth.token}` },
      allowAbsoluteUrls: false,
      maxRedirects: 0,
      timeout: 15_000,
      errorAdapter
    };
    this.teams = createAuthenticatedAxios({
      ...options,
      baseURL: 'https://betterstack.com/api'
    });
    this.incidents = createAuthenticatedAxios({
      ...options,
      baseURL: 'https://incidents.betterstack.com/api'
    });
  }
  async listTeams(page: number) {
    return parse(
      teamsPage,
      (await this.teams.get('/v4/teams', { params: { page, per_page: pageSize } })).data,
      'teams response'
    );
  }
  async getTeam(teamId: string) {
    return parse(
      z.object({ data: teamSchema }),
      (await this.teams.get(`/v4/teams/${teamId}`)).data,
      'team response'
    ).data;
  }
  async createHook(teamId: string, body: Record<string, unknown>) {
    return (
      await this.incidents.post<unknown>(hookPath, body, { params: { team_id: teamId } })
    ).data;
  }
  async getHook(teamId: string, hookId: string) {
    return (
      await this.incidents.get<unknown>(`${hookPath}/${hookId}`, {
        params: { team_id: teamId }
      })
    ).data;
  }
  async deleteHook(teamId: string, hookId: string) {
    await this.incidents.delete(`${hookPath}/${hookId}`, { params: { team_id: teamId } });
  }
  async listHooks(teamId: string, page: number) {
    return parse(
      z.object({
        data: z.array(z.object({ id: hookIdSchema })),
        pagination: z.object({ next: z.string().nullable() })
      }),
      (
        await this.incidents.get(hookPath, {
          params: { team_id: teamId, page, per_page: pageSize }
        })
      ).data,
      'outgoing webhook list'
    );
  }
}

export const teamIdentifier = (teamId: string) => `better-stack:${teamId}`;

export async function listTargets(client: OutgoingWebhookClient, token: unknown) {
  const max = 10;
  const page =
    token === null ? 1 : parse(z.number().int().min(2).max(max), token, 'page token');
  const { data, pagination } = await client.listTeams(page);
  return {
    targets: [...new Map(data.map(team => [team.id, team])).values()].map(team => ({
      webhookTargetIdentifier: teamIdentifier(team.id),
      name: team.attributes.name,
      metadata: { teamId: team.id },
      webhookTargetPayload: { teamId: team.id },
      targetOwnership: 'multi_user' as const
    })),
    nextPageToken: pagination.next && page < max ? page + 1 : null,
    isPartial: Boolean(pagination.next && page === max)
  };
}

const sameTeam = async (client: OutgoingWebhookClient, teamId: string) => {
  if ((await client.getTeam(teamId)).id !== teamId)
    throw failure('Better Stack returned a different team.');
};

export const webhookReceiverUrl = (url: string, secret: string) => {
  const destination = new URL(parse(z.string().url(), url, 'webhook URL'));
  if (
    destination.protocol !== 'https:' ||
    destination.username ||
    destination.password ||
    destination.hash ||
    destination.searchParams.has(receiverTokenParam)
  )
    throw failure(
      'Better Stack requires an HTTPS webhook URL without credentials or a fragment.'
    );
  destination.searchParams.set(receiverTokenParam, secret);
  return destination.href;
};

export async function register(
  client: OutgoingWebhookClient,
  family: Family,
  input: { webhookTargetPayload: unknown; webhookTargetIdentifier: string; webhookUrl: string }
) {
  const { teamId } = parse(targetSchema, input.webhookTargetPayload, 'webhook target');
  if (input.webhookTargetIdentifier !== teamIdentifier(teamId))
    throw failure('Better Stack webhook target does not match the selected team.');
  const url = input.webhookUrl;
  const secret = randomBytes(32).toString('hex');
  const receiverUrl = webhookReceiverUrl(url, secret);
  await sameTeam(client, teamId);
  // The documented event discriminator is in the native envelope, not in the
  // populated body template. Custom headers would also enable a custom template.
  const created = await client.createHook(teamId, {
    name: 'Event notifications',
    url: receiverUrl,
    trigger_type: family,
    ...(family === 'incident_change' ? toggles : {}),
    paused: false
  });
  const {
    data: { id: hookId }
  } = parse(
    z.object({ data: z.object({ id: hookIdSchema }) }),
    created,
    'created webhook identity'
  );
  try {
    const hook = parse(hookSchema, await client.getHook(teamId, hookId), 'saved webhook');
    const settings = hook.data.attributes;
    if (
      hook.data.id !== hookId ||
      settings.team_id !== teamId ||
      settings.trigger_type !== family ||
      settings.url !== receiverUrl ||
      settings.paused ||
      (family === 'incident_change' &&
        Object.entries(toggles).some(([key, enabled]) => settings[key] !== enabled))
    )
      throw failure('Better Stack saved a different webhook configuration than requested.');
  } catch (error) {
    await remove(client, teamId, hookId);
    throw error;
  }
  return {
    webhookRegistrationIdentifier: hookId,
    webhookRegistrationPayload: { teamId, hookId, family, secret, url }
  };
}

async function remove(client: OutgoingWebhookClient, teamId: string, hookId: string) {
  try {
    await client.deleteHook(teamId, hookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    // DELETE can also return 404 for credentials that cannot see the hook.
    for (let page = 1; page <= 10; page++) {
      const { data, pagination } = await client.listHooks(teamId, page);
      if (data.some(item => item.id === hookId)) throw error;
      if (!pagination.next) return;
    }
    throw error;
  }
}

export async function unregister(
  client: OutgoingWebhookClient,
  family: Family,
  payload: unknown
) {
  const saved = parse(registrationSchema, payload, 'webhook registration');
  if (saved.family !== family) throw failure('Better Stack webhook family does not match.');
  await sameTeam(client, saved.teamId);
  // Refuse to delete a webhook repurposed for another URL or family.
  try {
    const hook = parse(
      z.object({
        data: z.object({
          id: hookIdSchema,
          attributes: z.object({
            team_id: teamIdSchema,
            trigger_type: familySchema,
            url: z.string()
          })
        })
      }),
      await client.getHook(saved.teamId, saved.hookId),
      'saved webhook identity'
    ).data;
    if (
      hook.id !== saved.hookId ||
      hook.attributes.team_id !== saved.teamId ||
      hook.attributes.trigger_type !== family ||
      hook.attributes.url !== webhookReceiverUrl(saved.url, saved.secret)
    )
      throw failure(
        'Better Stack webhook identity no longer matches the original registration.'
      );
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
  }
  await remove(client, saved.teamId, saved.hookId);
}
