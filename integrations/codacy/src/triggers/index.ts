import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { CodacyClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 60 * 60_000;
const maxPages = 20;
const stateSchema = z.object({
  scope: z.string(),
  startedAt: z.number(),
  since: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()])),
  resume: z.object({ cursor: z.string(), newest: z.number() }).optional()
});
const itemSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  priority: z.string(),
  status: z.string(),
  openedAt: z.string(),
  dueAt: z.string().nullish(),
  repository: z.string().nullish(),
  securityCategory: z.string().nullish(),
  scanType: z.string().nullish(),
  cve: z.string().nullish(),
  htmlUrl: z.string().nullish()
});
const pageSchema = z.object({
  data: z.array(z.unknown()),
  pagination: z.object({ cursor: z.string().nullish() }).nullish()
});
const eventSchema = z.object({
  itemId: z.string(),
  title: z.string(),
  priority: z.string(),
  status: z.string(),
  openedAt: z.string(),
  dueAt: z.string().nullable(),
  repository: z.string().nullable(),
  category: z.string().nullable(),
  scanType: z.string().nullable(),
  cve: z.string().nullable(),
  url: z.string().nullable()
});

export const securityEvents = triggerGroup(spec, {
  key: 'security_events',
  name: 'Security Events',
  description: 'Watch for new security findings in the configured organization.',
  eventSchema
})
  .routingMatchers(async ({ auth, config }) => [
    {
      organization: `${config.provider}/${config.organization}`,
      credential: seenEntryKey(auth.token)
    }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const scope = `${ctx.config.provider}/${ctx.config.organization}`;
      const now = Date.now();
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: { scope, startedAt: now, since: now, seen: [] }
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Codacy checkpoint is invalid.'
      );
      const current =
        state.scope === scope
          ? state
          : { scope, startedAt: now, since: now, seen: [], resume: undefined };
      const client = new CodacyClient({
        token: ctx.auth.token,
        baseUrl: ctx.auth.baseUrl ?? 'https://app.codacy.com/api/v3',
        provider: ctx.config.provider,
        organization: ctx.config.organization
      });

      const floor = Math.max(current.startedAt, current.since - overlap);
      const seen = new Map(current.seen);
      const events: { idempotencyKey: string; payload: z.infer<typeof eventSchema> }[] = [];
      let cursor = current.resume?.cursor;
      let newest = current.resume?.newest ?? current.since;
      let done = false;
      for (let page = 0; page < maxPages && !done; page++) {
        const query = { limit: 100, cursor, sort: 'DetectedAt', direction: 'desc' };
        const result = parseWithServiceError(
          pageSchema,
          await client.searchSecurityItems({}, query),
          'Codacy returned an invalid security findings page.'
        );
        for (const raw of result.data) {
          const parsed = itemSchema.safeParse(raw);
          if (!parsed.success) continue;
          const item = parsed.data;
          const openedAt = Date.parse(item.openedAt);
          if (Number.isNaN(openedAt)) continue;
          if (openedAt < floor) {
            done = true;
            continue;
          }
          newest = Math.max(newest, openedAt);
          if (seen.has(item.id)) continue;
          seen.set(item.id, openedAt);
          events.push({
            idempotencyKey: item.id,
            payload: {
              itemId: item.id,
              title: item.title,
              priority: item.priority,
              status: item.status,
              openedAt: item.openedAt,
              dueAt: item.dueAt ?? null,
              repository: item.repository ?? null,
              category: item.securityCategory ?? null,
              scanType: item.scanType ?? null,
              cve: item.cve ?? null,
              url: item.htmlUrl ?? null
            }
          });
        }
        cursor = result.pagination?.cursor ?? undefined;
        if (!cursor) done = true;
      }
      const since = done ? newest : current.since;
      return {
        events,
        updatedState: {
          scope,
          startedAt: current.startedAt,
          since,
          seen: [...seen].filter(([, openedAt]) => openedAt >= since - overlap),
          ...(done || !cursor ? {} : { resume: { cursor, newest } })
        }
      };
    }
  })
  .build();

export const securityFindingDetected = SlateTrigger.create(spec, {
  key: 'security_finding_detected',
  name: 'Security Finding Detected'
})
  .triggerGroup(securityEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['priority', 'repository', 'scanType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'security_finding.detected',
    id: input.itemId,
    output: input
  }))
  .build();
