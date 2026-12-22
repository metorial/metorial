import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { NgrokClient } from '../lib/client';
import { spec } from '../spec';

const text = z.string().min(1);
const keyHash = (token: string) => createHash('sha256').update(token.trim()).digest('hex');
const eventSchema = z.object({
  sessionId: text,
  startedAt: text,
  credentialId: z.string().optional(),
  agentVersion: z.string().optional(),
  region: z.string().optional(),
  os: z.string().optional(),
  transport: z.string().optional()
});
const checkpoint = z
  .object({
    accountKey: z.string().regex(/^[a-f0-9]{64}$/),
    started: z.number().int().nonnegative(),
    through: z.number().int().nonnegative(),
    seen: z.array(seenEntrySchema).max(4000)
  })
  .refine(value => value.started <= value.through);
const overlap = 30 * 60_000;

// https://ngrok.com/docs/api-reference/tunnelsessions/list
export const agentSessions = triggerGroup(spec, {
  key: 'agent_sessions',
  name: 'Agent Sessions',
  description: 'Observe newly started ngrok agent sessions that are still online.',
  eventSchema
})
  .routingMatchers(async ctx =>
    ctx.auth?.token ? [{ accountKey: keyHash(ctx.auth.token) }] : []
  )
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (!ctx.auth?.token)
        throw createApiServiceError('Connect an ngrok API key with tunnel-sessions:read.');
      const client = new NgrokClient(ctx.auth.token);
      const accountKey = keyHash(ctx.auth.token);
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid saved ngrok agent session checkpoint.'
            );
      const now = Date.now();
      if (!state || state.accountKey !== accountKey) {
        await client.listTunnelSessions({ limit: 1 });
        return {
          events: [],
          updatedState: { accountKey, started: now, through: now, seen: [] }
        };
      }
      if (now <= state.through) return { events: [] };
      const since = Math.max(state.started, state.through - overlap);
      // https://ngrok.com/docs/api/api-filtering — constrain the fixed scan at the provider.
      const filter =
        `obj.started_at >= timestamp("${new Date(since).toISOString()}") && ` +
        `obj.started_at < timestamp("${new Date(now).toISOString()}")`;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const seen = new Map(state.seen.map(entry => [entry.key, entry]));
      const pageTokens = new Set<string>();
      let nextPageUri: string | undefined;
      for (let page = 0; page < 20; page++) {
        const response = await client.listTunnelSessions(
          nextPageUri ? { nextPageUri, filter } : { limit: 100, filter }
        );
        for (const session of response.tunnel_sessions) {
          const at = Date.parse(session.started_at ?? '');
          // A row without started_at cannot be identified as a new session.
          if (!Number.isFinite(at) || !session.id) {
            ctx.warn('ngrok_agent_sessions_missing_start_identity');
            continue;
          }
          if (at < since || at >= now) continue;
          const key = seenEntryKey(session.id);
          if (seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({
            idempotencyKey: session.id,
            payload: {
              sessionId: session.id,
              startedAt: new Date(at).toISOString(),
              credentialId: session.credential?.id,
              agentVersion: session.agent_version ?? undefined,
              region: session.region ?? undefined,
              os: session.os ?? undefined,
              transport: session.transport ?? undefined
            }
          });
        }
        nextPageUri = response.next_page_uri ?? undefined;
        if (!nextPageUri) {
          events.sort(
            (a, b) =>
              a.payload.startedAt.localeCompare(b.payload.startedAt) ||
              a.idempotencyKey.localeCompare(b.idempotencyKey)
          );
          return {
            events,
            updatedState: {
              accountKey,
              started: state.started,
              through: now,
              seen: pruneSeenEntries(seen.values(), {
                cutoff: now - overlap,
                maxEntries: 4000,
                onOverflow: dropped => ctx.warn(`ngrok_agent_session_dedup_limit: ${dropped}`)
              })
            }
          };
        }
        assertNewPageToken(pageTokens, nextPageUri, () =>
          createApiServiceError('ngrok repeated an agent session page token.')
        );
      }
      throw createApiServiceError(
        'This ngrok account exceeds the agent session scan limit; no polling checkpoint was advanced.'
      );
    }
  })
  .build();

export const agentSessionStarted = SlateTrigger.create(spec, {
  key: 'agent_session_started',
  name: 'Agent Session Started'
})
  .triggerGroup(agentSessions)
  .input(eventSchema)
  .output(eventSchema)
  .matches(payload => eventSchema.safeParse(payload).success)
  .eventAttributes(['sessionId', 'credentialId', 'region'])
  .map(async ctx => ({
    type: 'agent_session.started',
    id: ctx.input.sessionId,
    output: ctx.input
  }))
  .build();
