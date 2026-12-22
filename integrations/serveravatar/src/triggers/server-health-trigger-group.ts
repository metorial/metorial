import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ServerAvatarClient } from '../lib/client';
import { spec } from '../spec';

const numericId = z.number().int().positive();
const organizationId = z.string().regex(/^[1-9]\d*$/);
const health = z.string().trim().min(1).max(128);
const rowSchema = z.object({
  id: numericId,
  organization_id: numericId,
  name: z.string().nullish(),
  health_status: z.string().trim().max(128).nullish(),
  health_message: z.string().nullish()
});
const pageSchema = z.object({
  servers: z.array(rowSchema),
  pagination: z.object({
    currentPage: z.number().int().positive(),
    lastPage: z.number().int().positive(),
    total: z.number().int().nonnegative()
  })
});
const instant = z.iso.datetime();
const outputSchema = z.object({
  organizationId: numericId,
  serverId: numericId,
  serverName: z.string().nullish(),
  previousHealth: health,
  health,
  healthMessage: z.string().nullish(),
  observedAt: instant
});
const eventSchema = outputSchema.extend({ previousObservedAt: instant });
const maxPages = 30;
const scanSchema = z.object({
  organizationId,
  nextPage: z.number().int().min(2),
  lastPage: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  boundary: z.array(numericId),
  rows: z.array(rowSchema)
});
const stateSchema = z.object({
  version: z.literal(1),
  organizationId: organizationId.nullable(),
  observedAt: instant,
  health: z.array(z.tuple([z.string().regex(/^\d+:\d+$/), health])),
  observedByOrg: z.array(z.tuple([organizationId, instant])).optional(),
  nextOrganization: organizationId.optional(),
  scan: scanSchema.optional()
});
const eventId = (value: z.infer<typeof eventSchema>) =>
  JSON.stringify([
    value.organizationId,
    value.serverId,
    value.previousObservedAt,
    value.previousHealth,
    value.health
  ]);
const pollError = (message: string) =>
  createApiServiceError(message, { reason: 'serveravatar_health_poll_failed' });

export const serverHealth = triggerGroup(spec, {
  key: 'server_health',
  name: 'Server Health',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    { credentialId: createHash('sha256').update(auth.token).digest('hex') }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, config, input }) => {
      const configured = config.organizationId
        ? parseWithServiceError(
            organizationId,
            config.organizationId,
            'Invalid ServerAvatar organization ID.'
          )
        : null;
      const previous =
        input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              input.state,
              'Invalid ServerAvatar health checkpoint.'
            );
      if (previous && previous.organizationId !== configured) {
        throw pollError('The ServerAvatar checkpoint is for a different organization scope.');
      }
      const api = new ServerAvatarClient(auth);
      const ids = configured
        ? [configured]
        : [
            ...new Set(
              parseWithServiceError(
                z.array(z.object({ id: numericId })),
                await api.listOrganizations(),
                'ServerAvatar returned an invalid organization list.'
              ).map(row => String(row.id))
            )
          ].sort();
      const observedAt = new Date().toISOString();
      const active = new Set(ids);
      const priorHealth = new Map<string, Map<string, string>>();
      for (const [key, status] of previous?.health ?? []) {
        const [id, server] = key.split(':');
        if (!id || !server || !active.has(id)) continue;
        const entries = priorHealth.get(id) ?? new Map<string, string>();
        entries.set(server, status);
        priorHealth.set(id, entries);
      }
      const observedByOrg = new Map(previous?.observedByOrg);
      for (const id of observedByOrg.keys()) {
        if (!active.has(id)) observedByOrg.delete(id);
      }
      if (previous && !previous.observedByOrg) {
        for (const id of priorHealth.keys()) observedByOrg.set(id, previous.observedAt);
      }
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let requests = 0;
      const start = Math.max(
        0,
        ids.findIndex(id => id === previous?.nextOrganization)
      );
      const orderedIds = [...ids.slice(start), ...ids.slice(0, start)];
      const saved = previous?.scan;
      let nextOrganization: string | undefined;
      let scan: z.infer<typeof scanSchema> | undefined;

      const fetchPage = async (id: string, page: number) => {
        requests++;
        const result = parseWithServiceError(
          pageSchema,
          await api.listServers(id, { page }),
          'ServerAvatar returned an invalid server page.'
        );
        if (result.pagination.currentPage !== page)
          throw pollError('ServerAvatar returned inconsistent server pagination.');
        if (result.servers.some(server => String(server.organization_id) !== id))
          throw pollError('ServerAvatar returned a server from a different organization.');
        return result;
      };

      for (const id of orderedIds) {
        if (requests >= maxPages) {
          nextOrganization = id;
          break;
        }
        const progress = saved?.organizationId === id ? saved : undefined;
        if (progress) {
          const anchor = await fetchPage(id, progress.nextPage - 1);
          if (
            anchor.pagination.total !== progress.total ||
            anchor.pagination.lastPage !== progress.lastPage ||
            anchor.servers.length !== progress.boundary.length ||
            anchor.servers.some((server, index) => server.id !== progress.boundary[index])
          ) {
            // The offset moved. Keep the prior snapshot and start over on the next visit.
            continue;
          }
        }
        const rows = new Map(progress?.rows.map(row => [row.id, row] as const));
        let page = progress?.nextPage ?? 1;
        let total = progress?.total;
        let lastPage = progress?.lastPage;
        let boundary = progress?.boundary ?? [];
        let complete = false;
        for (; requests < maxPages; page++) {
          const result = await fetchPage(id, page);
          const pagination = result.pagination;
          if (
            pagination.lastPage < page ||
            (total != null && total !== pagination.total) ||
            (lastPage != null && lastPage !== pagination.lastPage)
          )
            throw pollError('ServerAvatar server counts changed during pagination.');
          total = pagination.total;
          lastPage = pagination.lastPage;
          boundary = result.servers.map(server => server.id);
          for (const server of result.servers) {
            if (rows.has(server.id))
              throw pollError('ServerAvatar returned a duplicate server.');
            rows.set(server.id, server);
          }
          if (page === lastPage) {
            complete = true;
            break;
          }
        }
        if (total == null || lastPage == null)
          throw pollError('ServerAvatar returned no pagination metadata.');
        if (!complete) {
          nextOrganization = id;
          scan = {
            organizationId: id,
            nextPage: page,
            lastPage,
            total,
            boundary,
            rows: [...rows.values()]
          };
          break;
        }
        if (rows.size !== total)
          throw pollError('ServerAvatar server counts changed during pagination.');
        const known = priorHealth.get(id);
        const previousObservedAt = observedByOrg.get(id);
        const current = new Map<string, string>();
        for (const server of rows.values()) {
          const key = String(server.id);
          const oldStatus = known?.get(key);
          const status = server.health_status || oldStatus;
          if (!status) continue;
          current.set(key, status);
          if (!previousObservedAt || !oldStatus || oldStatus === status) continue;
          const payload = {
            organizationId: server.organization_id,
            serverId: server.id,
            serverName: server.name,
            previousHealth: oldStatus,
            health: status,
            healthMessage: server.health_message,
            observedAt,
            previousObservedAt
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        priorHealth.set(id, current);
        observedByOrg.set(id, observedAt);
      }
      return {
        events,
        updatedState: {
          version: 1,
          organizationId: configured,
          observedAt,
          health: [...priorHealth].flatMap(([id, entries]) =>
            [...entries].map(([server, status]) => [`${id}:${server}`, status] as const)
          ),
          observedByOrg: [...observedByOrg],
          ...(nextOrganization ? { nextOrganization } : {}),
          ...(scan ? { scan } : {})
        }
      };
    }
  })
  .build();

export const serverHealthChanged = SlateTrigger.create(spec, {
  key: 'server_health_changed',
  name: 'Server Health Changed',
  description:
    'Occurs when a server reports a different health status from the previous observation.'
})
  .triggerGroup(serverHealth)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['organizationId', 'serverId', 'health', 'previousHealth'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'server.health.changed',
    id: eventId(input),
    output: outputSchema.parse(input)
  }))
  .build();
