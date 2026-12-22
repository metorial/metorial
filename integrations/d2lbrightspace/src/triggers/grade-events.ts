import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/helpers';
import { normalizeInstanceUrl } from '../lib/instance';
import { spec } from '../spec';

const PAGE_BUDGET = 4;
const SETTLE_MS = 5 * 60_000;
const MAX_LOOKBACK_MS = 364 * 86_400_000;
const reason = 'brightspace_grade_poll';
const id = z
  .union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()])
  .transform(String);
const timestamp = z.string().datetime({ offset: true });
const selectionSchema = z.object({
  orgUnitId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .describe('Course organization unit ID. Find it with list_enrollments or list_org_units.')
});
const rowSchema = z.object({
  OrgUnitId: id,
  UserId: id,
  GradeObjectIdentifier: id,
  GradeObjectName: z.string(),
  GradeObjectType: z.number(),
  LastModified: timestamp.nullable(),
  DisplayedGrade: z.string(),
  PointsNumerator: z.number().nullish(),
  PointsDenominator: z.number().nullish()
});
const pageSchema = z.object({
  Objects: z.array(z.unknown()),
  Next: z.string().min(1).max(4096).nullable()
});
const stateSchema = z.object({
  instanceUrl: z.string(),
  orgUnitId: z.string(),
  checkpoint: z.number().int(),
  pending: z
    .object({ through: z.number().int(), next: z.string().min(1).max(4096) })
    .optional()
});
const eventSchema = z.object({
  eventId: z.string(),
  instanceUrl: z.string(),
  orgUnitId: z.string(),
  userId: z.string(),
  gradeObjectId: z.string(),
  gradeObjectName: z.string(),
  gradeObjectType: z.number(),
  modifiedAt: timestamp,
  displayedGrade: z.string(),
  pointsEarned: z.number().nullable(),
  pointsPossible: z.number().nullable()
});

const connectedInstance = (auth: { instanceUrl?: string }, config: object) =>
  normalizeInstanceUrl(
    auth.instanceUrl ?? (config as { instanceUrl?: string }).instanceUrl ?? ''
  );

export const gradeEvents = triggerGroup(spec, {
  key: 'grade_events',
  name: 'Grade Events',
  eventSchema,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selection = selectionSchema.safeParse(ctx.input.selection);
      if (!selection.success)
        throw createApiServiceError('Select a Brightspace course to watch.', { reason });
      const { orgUnitId } = selection.data;
      const instanceUrl = connectedInstance(ctx.auth, ctx.config);
      const now = Date.now();
      const saved = stateSchema.nullable().safeParse(ctx.input.state);
      if (
        !saved.success ||
        (saved.data &&
          (saved.data.instanceUrl !== instanceUrl || saved.data.orgUnitId !== orgUnitId))
      ) {
        throw createApiServiceError(
          'Brightspace grade checkpoint does not match the selected course.',
          { reason }
        );
      }
      const checkpoint = saved.data?.checkpoint ?? now;
      const through = saved.data?.pending?.through ?? now - SETTLE_MS;
      if (checkpoint < now - MAX_LOOKBACK_MS) {
        throw createApiServiceError(
          'The Brightspace grade checkpoint exceeds the provider lookback limit. Re-enable the callback to start a new watch.',
          { reason }
        );
      }
      if (saved.data?.pending && through <= checkpoint) {
        throw createApiServiceError('Brightspace returned an invalid saved grade window.', {
          reason
        });
      }
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const client = createClient(ctx.config, ctx.auth);
      const modifiedSince = new Date(checkpoint - 1_000).toISOString();
      let next = saved.data?.pending?.next ?? null;
      const visited = new Set<string>();
      for (let pageIndex = 0; pageIndex < PAGE_BUDGET; pageIndex++) {
        if (next !== null) visited.add(next);
        const page = pageSchema.safeParse(
          await client.getBulkGradePage(orgUnitId, modifiedSince, next)
        );
        if (!page.success)
          throw createApiServiceError('Brightspace returned an invalid grade page.', {
            reason
          });
        for (const raw of page.data.Objects) {
          const parsed = rowSchema.safeParse(raw);
          if (!parsed.success) {
            ctx.warn('brightspace_grade_row_skipped');
            continue;
          }
          const row = parsed.data;
          if (row.OrgUnitId !== orgUnitId) {
            throw createApiServiceError(
              'Brightspace returned a grade from a different course.',
              { reason }
            );
          }
          if (row.LastModified === null) continue;
          const modified = Date.parse(row.LastModified);
          if (modified <= checkpoint || modified > through) continue;
          const eventId = JSON.stringify([
            instanceUrl,
            orgUnitId,
            row.UserId,
            row.GradeObjectIdentifier,
            row.LastModified
          ]);
          events.push({
            idempotencyKey: eventId,
            payload: {
              eventId,
              instanceUrl,
              orgUnitId,
              userId: row.UserId,
              gradeObjectId: row.GradeObjectIdentifier,
              gradeObjectName: row.GradeObjectName,
              gradeObjectType: row.GradeObjectType,
              modifiedAt: row.LastModified,
              displayedGrade: row.DisplayedGrade,
              pointsEarned: row.PointsNumerator ?? null,
              pointsPossible: row.PointsDenominator ?? null
            }
          });
        }
        next = page.data.Next;
        if (next === null || through <= checkpoint) {
          return {
            events,
            updatedState: { instanceUrl, orgUnitId, checkpoint: Math.max(checkpoint, through) }
          };
        }
        if (visited.has(next))
          throw createApiServiceError('Brightspace repeated a grade page link.', { reason });
      }
      ctx.warn({
        message: 'Brightspace grade scan will resume from its saved page.',
        reason: 'brightspace_grade_page_budget'
      });
      return {
        events,
        updatedState: { instanceUrl, orgUnitId, checkpoint, pending: { through, next } }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      instanceUrl: connectedInstance(ctx.auth, ctx.config),
      userId: parseWithServiceError(
        id,
        (await createClient(ctx.config, ctx.auth).getWhoAmI()).Identifier,
        'Brightspace did not return the connected user ID.',
        { reason }
      )
    }
  ])
  .build();

export const gradeValueChanged = SlateTrigger.create(spec, {
  key: 'grade_value_changed',
  name: 'Grade Value Changed',
  description:
    'A new or edited grade value becomes visible in the selected Brightspace course.'
})
  .triggerGroup(gradeEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['orgUnitId', 'userId', 'gradeObjectId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'grade.value_changed',
    id: ctx.input.eventId,
    output: ctx.input
  }))
  .build();
