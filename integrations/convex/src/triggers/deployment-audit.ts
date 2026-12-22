import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  isApiErrorRecord,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import {
  auditLogEntry,
  auditLogsTooOld,
  auditRetentionDays,
  ConvexClient,
  deploymentOrigin
} from '../lib/client';
import { spec } from '../spec';

const millis = z.number().int().nonnegative();
const output = auditLogEntry.extend({ deploymentUrl: z.string().min(1) });
const eventSchema = output.extend({ eventId: z.string().min(1) });
const checkpoint = z.object({
  scope: z.string(),
  from: millis,
  pending: z
    .object({
      through: millis,
      lastTime: millis,
      cursors: z.array(z.string().min(1)).min(1).max(1000)
    })
    .optional()
});
const issue = (message: string) =>
  createApiServiceError(message, { reason: 'convex_audit_poll_invalid' });
const isExpired = (error: unknown): error is Error & { data: { message?: unknown } } =>
  error instanceof Error &&
  'data' in error &&
  isApiErrorRecord(error.data) &&
  error.data.upstreamStatus === 403 &&
  error.data.upstreamCode === auditLogsTooOld;
const ingestionDelay = 60_000;
const day = 86_400_000;
const retentionBuffer = 3_600_000;
const fingerprint = (value: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(value, (_key, item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? Object.fromEntries(
              Object.keys(item)
                .sort()
                .map(key => [key, item[key]])
            )
          : item
      )
    )
    .digest('hex');

// https://docs.convex.dev/deployment-api/list-audit-log-events.md
export const deploymentAudit = triggerGroup(spec, {
  key: 'deployment_audit',
  name: 'Deployment Audit',
  description: 'Watch new administrative audit entries on the connected Convex deployment.',
  eventSchema
})
  .routingMatchers(async ({ auth, config }) => [
    {
      deploymentUrl: deploymentOrigin(config.deploymentUrl),
      credentialId: fingerprint(auth.token)
    }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { auth, config, input } = ctx;
      const client = new ConvexClient({ ...auth, ...config });
      // The authorized audit route itself is deployment-scoped, with redirects disabled.
      // Deployment Info uses a separate permission that this watch does not need.
      const scope = client.origin;
      const now = Date.now();
      if (input.state == null) {
        await client.listAuditLogEvents({ from: now, limit: 1 });
        return { events: [], updatedState: { scope, from: now } };
      }
      const saved = parseWithServiceError(
        checkpoint,
        input.state,
        'Invalid Convex audit checkpoint.'
      );
      if (saved.scope !== scope)
        throw issue('The audit checkpoint belongs to a different Convex deployment.');
      const through = saved.pending?.through ?? now - ingestionDelay;
      if (saved.pending && through <= saved.from)
        throw issue('Invalid Convex audit polling window.');
      if (through <= saved.from) return { events: [] };
      const cursors = [...(saved.pending?.cursors ?? [])];
      let lastTime = saved.pending?.lastTime ?? saved.from;
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      const finish = () => ({
        events: [...events.values()],
        updatedState: { scope, from: through }
      });
      for (let page = 0; page < 5; page++) {
        let result: Awaited<ReturnType<ConvexClient['listAuditLogEvents']>>;
        try {
          result = await client.listAuditLogEvents({
            from: saved.from,
            limit: 100,
            cursor: cursors.at(-1)
          });
        } catch (error) {
          if (!isExpired(error)) throw error;
          const message = error.data.message;
          const retention =
            typeof message === 'string' ? auditRetentionDays(message) : undefined;
          const recent = now - ingestionDelay;
          // Allow the next scheduled poll to read the verified baseline before it expires.
          const retained =
            retention === undefined ? recent : now - retention * day + retentionBuffer;
          let from = Math.max(saved.from + 1, lastTime, retained);
          try {
            await client.listAuditLogEvents({ from, limit: 1 });
          } catch (probeError) {
            if (!isExpired(probeError) || from >= recent) throw probeError;
            from = recent;
            await client.listAuditLogEvents({ from, limit: 1 });
          }
          ctx.warn({
            message:
              'The Convex audit checkpoint expired. Some audit history may be unavailable; polling will resume from a verified checkpoint.',
            reason: 'convex_audit_retention_gap',
            previousFrom: new Date(saved.from).toISOString(),
            resumeFrom: new Date(from).toISOString()
          });
          return { events: [...events.values()], updatedState: { scope, from } };
        }
        for (const row of result.items) {
          if (row.createTime < lastTime)
            throw issue('Convex returned audit entries out of timestamp order.');
          if (row.createTime >= through) return finish();
          lastTime = row.createTime;
          const eventId = fingerprint([
            scope,
            row.createTime,
            row.actor,
            row.action,
            row.metadata
          ]);
          events.set(eventId, {
            payload: { ...row, eventId, deploymentUrl: client.origin },
            idempotencyKey: eventId
          });
        }
        if (!result.pagination.hasMore) return finish();
        const cursor = result.pagination.nextCursor;
        if (!cursor || cursors.includes(cursor) || cursors.length >= 1000)
          throw issue(
            'Convex omitted or repeated a continuation cursor, or exceeded the audit window page limit.'
          );
        cursors.push(cursor);
      }
      return {
        events: [...events.values()],
        updatedState: { scope, from: saved.from, pending: { through, lastTime, cursors } }
      };
    }
  })
  .build();

export const deploymentAuditLogged = SlateTrigger.create(spec, {
  key: 'deployment_audit_logged',
  name: 'Deployment Audit Logged'
})
  .triggerGroup(deploymentAudit)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['deploymentUrl', 'action'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    id: eventId,
    type: 'deployment.audit.logged',
    output
  }))
  .build();
