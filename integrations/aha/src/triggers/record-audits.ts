import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { AhaClient } from '../lib/client';
import { spec } from '../spec';

const actions = ['create', 'update', 'destroy'] as const;
const id = z.string().regex(/^\d{1,20}$/);
const timestamp = z.iso.datetime({ offset: true });
const audit = z.object({
  id,
  audit_action: z.enum(actions),
  created_at: timestamp,
  auditable_type: z.string().min(1),
  auditable_id: id,
  associated_type: z.string().nullish(),
  associated_id: id.nullish(),
  user: z.object({ id, name: z.string().nullish() }).nullish(),
  changes: z
    .array(z.object({ field_name: z.string(), value: z.unknown() }).passthrough())
    .nullish()
});
const pagination = z.object({
  current_page: z.number().int().nonnegative(),
  total_pages: z.number().int().nonnegative()
});
const page = z.object({
  audits: z.array(audit),
  pagination: z.union([pagination, z.tuple([pagination]).transform(([entry]) => entry)])
});
const state = z.object({
  subdomain: z.string().min(1),
  through: z.iso.datetime(),
  pending: z.object({ until: z.iso.datetime(), afterId: id }).optional()
});
const input = audit.extend({ subdomain: z.string().min(1) });
const output = z.object({
  auditId: id,
  recordId: id,
  recordType: z.string(),
  action: z.enum(actions),
  occurredAt: timestamp,
  relatedRecordId: id.nullish(),
  relatedRecordType: z.string().nullish(),
  actorId: id.optional(),
  actorName: z.string().nullish(),
  changes: audit.shape.changes
});
const keyOf = (item: z.infer<typeof input>) => `${item.subdomain}:${item.id}`;
const failure = (message: string) => createApiServiceError(message, { reason: 'aha_audits' });

export const recordAudits = triggerGroup(spec, {
  key: 'record_audits',
  name: 'Record Audits',
  eventSchema: input
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const subdomain = AhaClient.resolveSubdomain(
        ctx.auth.subdomain,
        ctx.config
      ).toLowerCase();
      const now = Date.now();
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { subdomain, through: new Date(now).toISOString() }
        };
      const saved = state.safeParse(ctx.input.state);
      if (
        !saved.success ||
        saved.data.subdomain !== subdomain ||
        Date.parse(saved.data.through) > now
      )
        throw failure('The audit checkpoint does not match your connected Aha! account.');
      const from = Date.parse(saved.data.through);
      const availableUntil = Math.min(now - 300_000, from + 3_600_000);
      const to = saved.data.pending ? Date.parse(saved.data.pending.until) : availableUntil;
      if (saved.data.pending && (to <= from || to > availableUntil))
        throw failure('The pending Aha! audit window is invalid.');
      if (to <= from) return { events: [] };
      const through = new Date(to).toISOString();
      const client = new AhaClient(subdomain, ctx.auth.token);
      const events = new Map<string, z.infer<typeof input>>();
      const mappedEvents = () =>
        [...events].map(([idempotencyKey, payload]) => ({ payload, idempotencyKey }));
      // The API documents after_id for scanning. Compare as 64-bit IDs, never JS numbers.
      let afterId = saved.data.pending?.afterId ?? '0';
      for (let index = 1; index <= 15; index++) {
        const result = page.safeParse(
          await client.listAudits({
            created_since: saved.data.through,
            created_before: through,
            per_page: 100,
            page: 1,
            after_id: afterId
          })
        );
        if (!result.success) throw failure('Aha! returned an invalid audit page.');
        const { audits, pagination } = result.data;
        if (pagination.current_page !== 1 && !(pagination.total_pages === 0 && !audits.length))
          throw failure('Aha! returned an unexpected audit page number.');
        for (const audit of audits) {
          if (BigInt(audit.id) <= BigInt(afterId))
            throw failure('Aha! returned audit IDs out of cursor order.');
          afterId = audit.id;
          const at = Date.parse(audit.created_at);
          if (at < from || at >= to) continue;
          const payload = { ...audit, subdomain };
          events.set(keyOf(payload), payload);
        }
        if (pagination.total_pages <= 1) {
          return {
            events: mappedEvents(),
            updatedState: { subdomain, through }
          };
        }
        if (!audits.length) throw failure('Aha! returned no audit IDs to advance the cursor.');
      }
      return {
        events: mappedEvents(),
        updatedState: {
          subdomain,
          through: saved.data.through,
          pending: { until: through, afterId }
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      subdomain: AhaClient.resolveSubdomain(ctx.auth.subdomain, ctx.config).toLowerCase()
    }
  ])
  .build();

function auditTrigger(
  action: (typeof actions)[number],
  key: string,
  name: string,
  type: string
) {
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(recordAudits)
    .input(input)
    .output(output)
    .eventAttributes(['recordId', 'recordType', 'auditId'])
    .matches(payload => {
      const audit = input.safeParse(payload);
      return audit.success && audit.data.audit_action === action;
    })
    .map(async ({ input }) => ({
      id: keyOf(input),
      type,
      output: {
        auditId: input.id,
        recordId: input.auditable_id,
        recordType: input.auditable_type,
        action: input.audit_action,
        occurredAt: input.created_at,
        relatedRecordId: input.associated_id,
        relatedRecordType: input.associated_type,
        actorId: input.user?.id,
        actorName: input.user?.name,
        changes: input.changes
      }
    }))
    .build();
}

export const recordCreated = auditTrigger(
  'create',
  'record_created',
  'Record Created',
  'record.created'
);
export const recordUpdated = auditTrigger(
  'update',
  'record_updated',
  'Record Updated',
  'record.updated'
);
export const recordDeleted = auditTrigger(
  'destroy',
  'record_deleted',
  'Record Deleted',
  'record.deleted'
);
