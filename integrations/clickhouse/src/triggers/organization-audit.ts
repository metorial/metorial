import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { ClickHouseClient } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const maxWindowMs = 60 * minute;
const indexingDelayMs = 15 * minute;
const maxActivities = 500;
const maxReads = 5;
const identifier = z.string().min(1).max(128);
const organizationIdSchema = z.guid();
const activitySchema = z.object({
  id: identifier,
  createdAt: z.iso.datetime({ offset: true }),
  type: identifier,
  organizationId: organizationIdSchema.nullish(),
  serviceId: identifier.nullish(),
  actorId: identifier.nullish(),
  actorType: identifier.nullish()
});
const outputSchema = z.object({
  activityId: identifier,
  organizationId: organizationIdSchema,
  activityType: identifier,
  createdAt: activitySchema.shape.createdAt,
  serviceId: identifier.nullable(),
  actorId: identifier.nullable(),
  actorType: identifier.nullable()
});
const eventSchema = outputSchema.extend({ type: z.literal('audit.activity_recorded') });
const stateSchema = z.object({
  organizationId: organizationIdSchema,
  fromMs: z
    .number()
    .int()
    .min(0)
    .max(8_640_000_000_000_000 - minute)
});

const fail = (message: string) =>
  createApiServiceError(message, { reason: 'clickhouse_organization_audit' });
const getOrganizationId = (value: string) => {
  const parsed = organizationIdSchema.safeParse(value.trim().toLowerCase());
  if (!parsed.success) throw fail('A valid ClickHouse Cloud organization ID is required.');
  return parsed.data;
};
const eventId = (event: z.infer<typeof outputSchema>) =>
  JSON.stringify([event.organizationId, event.activityId]);

export const organizationAudit = triggerGroup(spec, {
  key: 'organization_audit',
  name: 'Organization Audit Log',
  description: 'Watch new ClickHouse Cloud audit activity for the connected organization.',
  eventSchema
})
  .routingMatchers(async ctx => [
    { organizationId: getOrganizationId(ctx.config.organizationId) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const organizationId = getOrganizationId(ctx.config.organizationId);
      const now = Date.now();
      const saved = stateSchema.safeParse(ctx.input.state);
      if (ctx.input.state != null && !saved.success)
        throw fail('Invalid audit log checkpoint.');
      if (!saved.success || saved.data.organizationId !== organizationId) {
        return { events: [], updatedState: { organizationId, fromMs: now } };
      }

      const { fromMs } = saved.data;
      let untilMs = Math.min(now - indexingDelayMs, fromMs + maxWindowMs);
      if (untilMs <= fromMs) return { events: [] };
      const client = new ClickHouseClient({ token: ctx.auth.token, organizationId });

      for (let read = 0; read < maxReads; read++) {
        const response = await client.listActivities(
          {
            // Pad the provider bounds so its endpoint's inclusivity does not decide ownership.
            fromDate: new Date(fromMs - 1000).toISOString(),
            toDate: new Date(untilMs + 1000).toISOString()
          },
          { maxContentLength: 2 * 1024 * 1024 }
        );
        if (!Array.isArray(response)) throw fail('Invalid audit log response.');
        // The API documents time filters but does not support a page cursor.
        if (response.length > maxActivities) {
          if (untilMs - fromMs <= 1000) break;
          untilMs = fromMs + Math.floor((untilMs - fromMs) / 2);
          continue;
        }

        const rows = z.array(activitySchema).safeParse(response);
        if (!rows.success) throw fail('Invalid audit activity in the requested window.');
        const ordered = rows.data
          .map(row => ({ row, timestamp: Date.parse(row.createdAt) }))
          .sort(
            (a, b) =>
              a.timestamp - b.timestamp ||
              (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0)
          );
        const seen = new Set<string>();
        const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
        for (const { row, timestamp } of ordered) {
          if (
            row.organizationId != null &&
            row.organizationId.toLowerCase() !== organizationId
          ) {
            throw fail('The audit log returned activity from another organization.');
          }
          if (timestamp < fromMs || timestamp >= untilMs || seen.has(row.id)) continue;
          seen.add(row.id);
          const payload = {
            type: 'audit.activity_recorded' as const,
            activityId: row.id,
            organizationId,
            activityType: row.type,
            createdAt: row.createdAt,
            serviceId: row.serviceId ?? null,
            actorId: row.actorId ?? null,
            actorType: row.actorType ?? null
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        return { events, updatedState: { organizationId, fromMs: untilMs } };
      }
      throw fail(
        'The audit log window exceeds the polling limit; the checkpoint was not advanced.'
      );
    }
  })
  .build();

export const auditActivityRecorded = SlateTrigger.create(spec, {
  key: 'audit_activity_recorded',
  name: 'Audit Activity Recorded',
  description: 'Fires when an organization audit activity is recorded in ClickHouse Cloud.'
})
  .triggerGroup(organizationAudit)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['organizationId', 'activityType', 'serviceId', 'actorId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: eventId(output), output }))
  .build();
