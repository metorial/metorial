import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { AdminClient } from '../lib/admin-client';
import { spec } from '../spec';

const authentication = ['login', 'logout'] as const;
const membership = ['add_user', 'remove_user', 'update_user_role'] as const;
const apiKeys = ['team_api_key', 'user_api_key', 'api_key'] as const;
const eventTypes = [...authentication, ...membership, ...apiKeys] as const;
const eventType = z.enum(eventTypes);
const teamIdSchema = z.number().int().positive();
const providerEvent = z.object({
  event_id: z.string().min(1),
  timestamp: z.iso.datetime({ offset: true }),
  event_type: z.string(),
  user_email: z.string().optional(),
  application_type: z.string().optional(),
  event_data: z
    .object({
      user_email: z.string().optional(),
      action: z.string().optional(),
      old_role: z.string().optional(),
      new_role: z.string().optional(),
      role: z.string().optional(),
      success: z.boolean().optional(),
      api_key_id: z.string().optional()
    })
    .nullish()
});
const pageSchema = z.object({
  events: z.array(providerEvent),
  params: z.object({ teamId: teamIdSchema }),
  pagination: z.object({
    page: z.number().int().positive(),
    totalCount: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
    hasNextPage: z.boolean()
  })
});
const eventSchema = z.object({
  id: z.string().min(1),
  teamId: teamIdSchema,
  timestamp: z.iso.datetime({ offset: true }),
  eventType,
  actor: z.string().optional(),
  application: z.string().optional(),
  subjectEmail: z.string().optional(),
  action: z.string().optional(),
  role: z.string().optional(),
  previousRole: z.string().optional(),
  success: z.boolean().optional(),
  apiKeyId: z.string().optional()
});
const checkpoint = z.object({
  teamId: teamIdSchema,
  from: z.number().int().nonnegative(),
  windowMs: z.number().int().positive().optional()
});
const delay = 2 * 60 * 1000;
const oneDay = 24 * 60 * 60 * 1000;
const pageBudget = 10;

const readPage = async (
  client: AdminClient,
  from: number,
  through: number,
  page: number,
  pageSize: number
) =>
  parseWithServiceError(
    pageSchema,
    await client.getAuditLogs({
      startTime: new Date(from).toISOString(),
      endTime: new Date(through).toISOString(),
      eventTypes: eventTypes.join(','),
      page,
      pageSize
    }),
    'Cursor returned an invalid audit log page.'
  );

// https://cursor.com/docs/account/teams/admin-api#get-audit-logs
export const auditEvents = triggerGroup(spec, {
  key: 'audit_events',
  name: 'Team Audit Events',
  description:
    'Watch an Enterprise team’s security and membership activity using a Team Admin API key.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Cursor audit checkpoint.'
            );
      const client = new AdminClient(ctx.auth);
      const now = Date.now();
      if (!state) {
        const { params } = await readPage(client, now - 1000, now, 1, 1);
        return { events: [], updatedState: { from: now, teamId: params.teamId } };
      }

      const through = Math.min(now - delay, state.from + (state.windowMs ?? oneDay));
      if (through <= state.from) return { events: [] };
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const seen = new Set<string>();
      let total: number | undefined;
      for (let page = 1; page <= pageBudget; page++) {
        const result = await readPage(client, state.from, through, page, 500);
        if (result.params.teamId !== state.teamId)
          throw createApiServiceError(
            'The Cursor audit checkpoint belongs to a different team.'
          );
        const pagination = result.pagination;
        if (
          pagination.page !== page ||
          (total !== undefined && total !== pagination.totalCount)
        )
          throw createApiServiceError('The Cursor audit log changed during pagination.');
        total = pagination.totalCount;
        if (pagination.totalPages > pageBudget) {
          const windowMs = Math.floor((through - state.from) / 2);
          if (page !== 1 || windowMs < 1)
            throw createApiServiceError(
              'The Cursor audit log window exceeds the polling page limit.'
            );
          ctx.warn('cursor_audit_window_reduced');
          return { events: [], updatedState: { ...state, windowMs } };
        }

        for (const row of result.events) {
          if (seen.has(row.event_id))
            throw createApiServiceError('Cursor repeated an audit event during pagination.');
          seen.add(row.event_id);
          const type = eventType.safeParse(row.event_type);
          const at = Date.parse(row.timestamp);
          if (!type.success || at < state.from || at >= through) continue;

          events.push({
            idempotencyKey: row.event_id,
            payload: {
              id: row.event_id,
              timestamp: row.timestamp,
              teamId: state.teamId,
              eventType: type.data,
              actor: row.user_email,
              application: row.application_type,
              subjectEmail: row.event_data?.user_email,
              action: row.event_data?.action,
              role: row.event_data?.new_role ?? row.event_data?.role,
              previousRole: row.event_data?.old_role,
              success: row.event_data?.success,
              apiKeyId: row.event_data?.api_key_id
            }
          });
        }
        if (!pagination.hasNextPage) {
          if (seen.size !== total)
            throw createApiServiceError(
              'Cursor did not return every audit event in the polling window.'
            );
          return { events, updatedState: { teamId: state.teamId, from: through } };
        }
      }
      throw createApiServiceError(
        'The Cursor audit log window exceeds the polling page limit.'
      );
    }
  })
  .routingMatchers(async ctx => {
    const now = Date.now();
    const { params } = await readPage(new AdminClient(ctx.auth), now - 1000, now, 1, 1);
    return [{ teamId: params.teamId }];
  })
  .build();

const auditTrigger = (
  key: string,
  name: string,
  types: readonly z.infer<typeof eventType>[]
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(auditEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['teamId', 'eventType', 'application', 'apiKeyId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && types.includes(parsed.data.eventType);
    })
    .map(async ({ input }) => ({
      type: `audit.${input.eventType}`,
      id: input.id,
      output: input
    }))
    .build();

export const auditAuthentication = auditTrigger(
  'audit_authentication',
  'Team Audit Authentication',
  authentication
);
export const auditMembership = auditTrigger(
  'audit_membership',
  'Team Audit Membership',
  membership
);
export const auditApiKey = auditTrigger(
  'audit_api_key',
  'Team Audit API Key Activity',
  apiKeys
);
