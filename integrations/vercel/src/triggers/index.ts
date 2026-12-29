import { ServiceError } from '@lowerdeck/error';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { vercelServiceError } from '../lib/errors';
import { spec } from '../spec';

const kinds = ['deployment.created', 'deployment.succeeded', 'deployment.error'] as const;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const teamIdSchema = z.string().regex(/^team_[A-Za-z0-9_-]{1,123}$/);
const target = z.object({ teamId: teamIdSchema });
const secret = z.string().min(1).max(1024);
const registration = target.extend({ hookId: id, secret });
const hook = z.object({
  id,
  ownerId: teamIdSchema,
  url: z.string(),
  events: z.array(z.string()),
  projectIds: z.array(id).optional()
});
const createdHook = hook.extend({ secret });
const team = z.object({
  id: teamIdSchema,
  name: z.string().min(1).nullable(),
  billing: z.object({ plan: z.string() }).nullable(),
  limited: z.boolean().optional(),
  membership: z.object({ role: z.string(), confirmed: z.boolean().optional() }).optional()
});
// Team discovery can return limited records without billing details.
const discoveryTeam = team.extend({ billing: team.shape.billing.optional() });
const teamsPage = z.object({
  teams: z.array(discoveryTeam).max(20),
  pagination: z.object({ next: z.int().positive().nullable() })
});
const tokenPage = z.object({ until: z.int().positive(), pages: z.int().min(1).max(9) });
const envelope = z.object({
  id,
  type: z.string(),
  createdAt: z.int().nonnegative(),
  payload: z.unknown()
});
const delivery = envelope.extend({
  type: z.enum(kinds),
  payload: z.object({
    team: z.object({ id: teamIdSchema }),
    deployment: z.object({ id, name: z.string().min(1), url: z.string().min(1) }),
    project: z.object({ id }),
    target: z.string().nullable().optional(),
    links: z.object({ deployment: z.string().optional() }).optional()
  })
});
const output = z.object({
  eventId: id,
  teamId: teamIdSchema,
  deploymentId: id,
  projectId: id,
  projectName: z.string(),
  deploymentUrl: z.string(),
  dashboardUrl: z.string().optional(),
  target: z.string().nullable().optional(),
  createdAt: z.iso.datetime()
});
const event = output.extend({ type: z.enum(kinds) });
const eventKey = (value: z.infer<typeof event>) => `${value.teamId}:${value.eventId}`;
const upstreamStatus = (error: unknown) =>
  error instanceof ServiceError ? error.data.upstreamStatus : undefined;
const accountAuth = (auth: {
  teamId?: string;
  installationId?: string;
  refreshToken?: string;
  expiresAt?: string;
}) => !auth.installationId && !auth.teamId && !auth.refreshToken && !auth.expiresAt;
const isSameHook = (entry: z.infer<typeof hook>, teamId: string, url: string) =>
  entry.ownerId === teamId &&
  entry.url === url &&
  !entry.projectIds?.length &&
  entry.events.length === kinds.length &&
  kinds.every(kind => entry.events.includes(kind));
const readTeam = async (client: Client, teamId: string, allowLimited = false) => {
  const found = parseWithServiceError(
    allowLimited ? discoveryTeam : team,
    await client.getTeam(teamId),
    'Vercel returned an invalid team.'
  );
  if (found.id !== teamId)
    throw vercelServiceError('The Vercel team returned by the API does not match the target.');
  return found;
};
const eligible = (found: z.infer<typeof discoveryTeam>) =>
  found.limited !== true &&
  found.billing != null &&
  ['pro', 'enterprise'].includes(found.billing.plan) &&
  ['OWNER', 'MEMBER'].includes(found.membership?.role ?? '') &&
  found.membership?.confirmed !== false;
const listHooks = async (client: Client, teamId: string) => {
  const entries = parseWithServiceError(
    z.array(hook),
    await client.listWebhooks(),
    'Vercel returned an invalid webhook list.'
  );
  if (entries.some(entry => entry.ownerId !== teamId))
    throw vercelServiceError('The Vercel webhook list is for a different team.');
  return entries;
};
const remove = async (client: Client, teamId: string, hookId: string) => {
  try {
    await client.deleteWebhook(hookId);
  } catch (error) {
    if (
      upstreamStatus(error) !== 404 ||
      (await listHooks(client, teamId)).some(entry => entry.id === hookId)
    )
      throw error;
  }
};

export let deploymentEvents = triggerGroup(spec, {
  key: 'deployment_events',
  name: 'Deployment Events',
  description: 'Watch deployment creation, success, and errors in Vercel teams.',
  eventSchema: event
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const { pageToken } = ctx.input;
        const cursor =
          pageToken === null
            ? null
            : parseWithServiceError(tokenPage, pageToken, 'Invalid Vercel team page token.');
        if (!accountAuth(ctx.auth)) return { targets: [], nextPageToken: null };
        const configured = ctx.config.teamId
          ? parseWithServiceError(
              teamIdSchema,
              ctx.config.teamId,
              'Invalid configured Vercel team ID.'
            )
          : undefined;
        if (configured && cursor)
          throw vercelServiceError('A single Vercel team does not have multiple pages.');
        const client = new Client({ token: ctx.auth.token });
        let result: z.infer<typeof teamsPage>;
        try {
          result = configured
            ? {
                teams: [await readTeam(client, configured, true)],
                pagination: { next: null }
              }
            : parseWithServiceError(
                teamsPage,
                await client.listTeams({ limit: 20, until: cursor?.until }),
                'Invalid Vercel team listing.'
              );
        } catch (error) {
          if (configured && (upstreamStatus(error) === 403 || upstreamStatus(error) === 404)) {
            ctx.warn('vercel_webhook_access_denied');
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
        const eligibleTeams = new Map(
          result.teams.filter(eligible).map(found => [found.id, found.name])
        );
        const targets = Array.from(eligibleTeams, ([teamId, name]) => ({
          webhookTargetIdentifier: teamId,
          webhookTargetPayload: { teamId },
          name: name ?? `Vercel team (${teamId})`,
          metadata: { teamId },
          targetOwnership: 'multi_user' as const
        }));
        const next = result.pagination.next;
        if (next !== null && cursor && next >= cursor.until)
          throw vercelServiceError('Vercel team discovery did not advance.');
        const pages = (cursor?.pages ?? 0) + 1;
        if (next !== null && pages >= 10) {
          ctx.warn('vercel_webhook_team_discovery_limit');
          return { targets, nextPageToken: null, isPartial: true };
        }
        return { targets, nextPageToken: next === null ? null : { until: next, pages } };
      },
      webhookRegister: async ctx => {
        const { teamId } = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Vercel webhook target.'
        );
        if (
          !accountAuth(ctx.auth) ||
          ctx.input.webhookTargetIdentifier !== teamId ||
          (ctx.config.teamId && ctx.config.teamId !== teamId)
        ) {
          throw vercelServiceError(
            'This Vercel access token is not connected to the webhook target team.'
          );
        }
        const callback = ctx.input.webhookUrl;
        const url = URL.canParse(callback) ? new URL(callback) : null;
        if (url?.protocol !== 'https:' || url.username || url.password || url.hash) {
          throw vercelServiceError('Vercel webhooks require a public HTTPS URL.');
        }
        const client = new Client({ token: ctx.auth.token, teamId });
        if (!eligible(await readTeam(client, teamId)))
          throw vercelServiceError(
            'Vercel account webhooks require a Pro or Enterprise team and webhook management access.'
          );
        const existing = (await listHooks(client, teamId)).filter(
          entry => entry.url === callback
        );
        if (existing.some(entry => !isSameHook(entry, teamId, callback))) {
          throw vercelServiceError(
            'An unexpected Vercel webhook already uses this callback URL.'
          );
        }
        // The provider only returns the secret at creation. Replace only exact orphaned hooks
        // for this registration URL so a retry can recover a lost create result.
        for (const entry of existing) await remove(client, teamId, entry.id);
        const created = await client.createWebhook({ url: callback, events: [...kinds] });
        const accepted = createdHook.safeParse(created);
        if (!accepted.success || !isSameHook(accepted.data, teamId, callback)) {
          const createdId = id.safeParse(created?.id);
          if (createdId.success) await remove(client, teamId, createdId.data);
          throw vercelServiceError('Vercel did not create the requested deployment webhook.');
        }
        return {
          webhookRegistrationIdentifier: accepted.data.id,
          webhookRegistrationPayload: {
            teamId,
            hookId: accepted.data.id,
            secret: accepted.data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const { teamId, hookId } = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Vercel webhook.'
        );
        if (!accountAuth(ctx.auth) || (ctx.config.teamId && ctx.config.teamId !== teamId)) {
          throw vercelServiceError('The current Vercel connection does not own this webhook.');
        }
        const client = new Client({ token: ctx.auth.token, teamId });
        await readTeam(client, teamId);
        await remove(client, teamId, hookId);
      }
    },
    // https://vercel.com/docs/webhooks/webhooks-api#securing-webhooks
    process: async ctx => {
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `vercel_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-vercel-signature');
      if (!signature || !/^[a-f0-9]{40}$/.test(signature))
        return reject('invalid_signature_header', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: raw,
          signature,
          algorithm: 'sha1',
          digest: 'hex'
        })
      ) {
        return reject('signature_invalid', 401);
      }
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return reject('invalid_json', 400);
      }
      const header = envelope.safeParse(body);
      if (!header.success) return reject('invalid_event', 400);
      const age = Date.now() - header.data.createdAt;
      if (age < -300_000 || age > 86_400_000) return reject('stale_delivery', 401);
      if (!kinds.some(kind => kind === header.data.type))
        return reject('unsupported_event', 200);
      const parsed = delivery.safeParse(body);
      if (!parsed.success) return reject('invalid_deployment', 400);
      const { id: eventId, type, createdAt, payload: details } = parsed.data;
      if (details.team.id !== saved.data.teamId) return reject('team_mismatch', 403);
      const payload = {
        eventId,
        type,
        createdAt: new Date(createdAt).toISOString(),
        teamId: details.team.id,
        deploymentId: details.deployment.id,
        projectId: details.project.id,
        projectName: details.deployment.name,
        deploymentUrl: details.deployment.url,
        dashboardUrl: details.links?.deployment,
        target: details.target
      };
      return {
        // The runtime routes automatic hooks through their verified target subscriptions.
        events: [{ payload, idempotencyKey: eventKey(payload), matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export let deploymentChanged = SlateTrigger.create(spec, {
  key: 'deployment_changed',
  name: 'Deployment Changed',
  description: 'A Vercel deployment was created, succeeded, or failed.'
})
  .triggerGroup(deploymentEvents)
  .input(event)
  .output(output)
  .eventAttributes(['teamId', 'projectId', 'deploymentId', 'target'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input }) => {
    const { type, ...data } = input;
    return { type, id: eventKey(input), output: data };
  })
  .build();
