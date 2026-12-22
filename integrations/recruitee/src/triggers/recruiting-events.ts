import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { RecruiteeClient } from '../lib/client';
import { spec } from '../spec';

const numericId = z.number().int().positive();
const unixSecond = z.number().int().nonnegative();
const hour = 3600;
const limit = 100;
const maxPages = 20;
const candidate = z.object({ id: numericId, created_at: z.iso.datetime({ offset: true }) });
const searchPage = z.object({
  hits: z.array(candidate).max(limit),
  total: z.number().int().nonnegative().optional()
});
const checkpoint = z
  .object({
    version: z.literal(1),
    companyId: numericId,
    adminId: numericId,
    through: unixSecond,
    pending: z.object({ end: unixSecond, probeThrough: unixSecond }).optional()
  })
  .refine(
    ({ through, pending }) =>
      !pending ||
      (pending.probeThrough > through &&
        pending.probeThrough <= pending.end &&
        pending.end - through <= hour)
  );
const eventSchema = z.object({
  event_type: z.literal('new_candidate'),
  payload: z.object({
    company: z.object({ id: numericId }),
    candidate
  })
});
const getId = ({ payload }: z.infer<typeof eventSchema>) =>
  `${payload.company.id}:candidate:${payload.candidate.id}`;
const connect = (ctx: {
  auth: { token: string; companyId?: string; adminId?: string };
  config: { companyId?: string; companySubdomain?: string };
}) =>
  new RecruiteeClient({
    token: ctx.auth.token,
    companyId: ctx.config.companyId ?? ctx.auth.companyId,
    companySubdomain: ctx.config.companySubdomain,
    expectedCompanyId: ctx.auth.companyId,
    expectedAdminId: ctx.auth.adminId
  });

export const recruitingEvents = triggerGroup(spec, {
  key: 'recruiting_events',
  name: 'Recruiting Events',
  description: 'Detects newly created candidates visible to the connected hiring role.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      // The hosted poller delivers only to the instance whose personal token made this query.
      const client = connect(ctx);
      const { companyId, adminId } = await client.identity();
      const binding = { version: 1, companyId, adminId };
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'The saved Recruitee candidate checkpoint is invalid.'
            );
      if (saved && (saved.companyId !== companyId || saved.adminId !== adminId))
        throw createApiServiceError(
          'The saved Recruitee candidate checkpoint belongs to a different company or token owner.'
        );
      const now = Math.floor(Date.now() / 1000);
      if (!saved) return { events: [], updatedState: { ...binding, through: now } };
      const end = saved.pending?.end ?? Math.min(now - 60, saved.through + hour);
      const through = saved.pending?.probeThrough ?? end;
      const width = through - saved.through;
      if (width <= 0) return { events: [] };
      const filters = JSON.stringify([
        { field: 'created_at', gte: saved.through, lt: through }
      ]);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const seen = new Set<number>();
      let expectedTotal: number | undefined;
      let lastCreated = saved.through * 1000;
      for (let page = 1; page <= maxPages; page++) {
        const { hits, total } = parseWithServiceError(
          searchPage,
          await client.request('get', '/search/new/candidates', undefined, {
            limit,
            page,
            sort_by: 'created_at_asc',
            filters_json: filters
          }),
          'Recruitee did not return valid candidate IDs and creation timestamps.'
        );
        if (page === 1) expectedTotal = total;
        else if (total !== expectedTotal)
          throw createApiServiceError(
            'Recruitee changed the candidate search total while paging.'
          );
        for (const candidate of hits) {
          const created = Date.parse(candidate.created_at);
          if (
            !Number.isFinite(created) ||
            created < saved.through * 1000 ||
            created >= through * 1000
          )
            throw createApiServiceError(
              'Recruitee returned a candidate outside the requested period.'
            );
          if (seen.has(candidate.id))
            throw createApiServiceError(
              'Recruitee returned a duplicate candidate while paging.'
            );
          if (created < lastCreated)
            throw createApiServiceError(
              'Recruitee returned candidates out of order while paging.'
            );
          lastCreated = created;
          seen.add(candidate.id);
          const payload = {
            event_type: 'new_candidate' as const,
            payload: { company: { id: companyId }, candidate }
          };
          events.push({ payload, idempotencyKey: getId(payload) });
        }
        if (total !== undefined ? seen.size === total : hits.length < limit) {
          return {
            events,
            updatedState: {
              ...binding,
              through,
              ...(through < end
                ? { pending: { end, probeThrough: Math.min(end, through + width * 2) } }
                : {})
            }
          };
        }
        if (hits.length < limit || (total !== undefined && seen.size > total))
          throw createApiServiceError(
            'Recruitee returned inconsistent candidate search pages.'
          );
      }
      if (width === 1)
        throw createApiServiceError(
          'A one-second Recruitee candidate search window exceeded 20 pages. The checkpoint was not advanced.'
        );
      // Discard the partial search and retry the oldest half of the same closed backlog.
      ctx.warn({
        message:
          'Recruitee candidate search exceeded the page budget; retrying a smaller window.',
        reason: 'recruitee_candidate_window_page_limit'
      });
      return {
        events: [],
        updatedState: {
          ...binding,
          through: saved.through,
          pending: { end, probeThrough: saved.through + Math.floor(width / 2) }
        }
      };
    }
  })
  .routingMatchers(async ctx => {
    const { companyId, adminId } = await connect(ctx).identity();
    return [{ companyId: String(companyId), adminId: String(adminId) }];
  })
  .build();

const output = z.object({
  eventId: numericId,
  companyId: numericId,
  occurredAt: z.iso.datetime(),
  subtype: z.string().nullish(),
  candidateId: numericId.optional(),
  offerId: numericId.optional(),
  payload: eventSchema.shape.payload
});

export const candidateCreated = SlateTrigger.create(spec, {
  key: 'candidate_created',
  name: 'Candidate Created'
})
  .triggerGroup(recruitingEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['companyId', 'candidateId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'candidate.created',
    id: getId(input),
    output: {
      eventId: input.payload.candidate.id,
      companyId: input.payload.company.id,
      occurredAt: new Date(input.payload.candidate.created_at).toISOString(),
      subtype: null,
      candidateId: input.payload.candidate.id,
      payload: input.payload
    }
  }))
  .build();
