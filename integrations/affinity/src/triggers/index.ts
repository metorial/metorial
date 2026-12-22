import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { AffinityClient } from '../lib/client';
import { spec } from '../spec';

const id = z.number().int().positive();
const timestamp = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/);
const selectionSchema = z.object({
  fieldId: id.describe('Field to watch. Use Get Fields to find its ID.')
});
const cursorSchema = z.object({ changedAt: timestamp, afterId: id.optional() });
const stateSchema = z.object({ tenantId: id, fieldId: id, cursor: cursorSchema });
const eventSchema = z.object({
  changeId: id,
  fieldId: id,
  entityId: id,
  listEntryId: id.nullable(),
  action: z.enum(['created', 'deleted', 'updated']),
  changedAt: timestamp,
  value: z.unknown()
});
const actions = ['created', 'deleted', 'updated'] as const;
const pageSize = 100;
const invalidPage = () =>
  createApiServiceError('Affinity returned an invalid field change page.');
const timeKey = (value: string) => {
  const [whole, fraction = ''] = value.slice(0, -1).split('.');
  return `${whole}.${fraction.padEnd(6, '0')}`;
};

export const fieldValueEvents = triggerGroup(spec, {
  key: 'field_value_events',
  name: 'Field Value Events',
  description: 'Watch recorded changes to one Affinity field.',
  eventSchema,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { fieldId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an Affinity field to watch.'
      );
      const client = new AffinityClient(ctx.auth.token);
      const tenantId = (await client.whoAmI()).tenant.id;
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Affinity field checkpoint.'
            );
      if (saved && (saved.fieldId !== fieldId || saved.tenantId !== tenantId))
        throw createApiServiceError(
          'The Affinity field checkpoint belongs to a different field or account.'
        );

      let cursor: z.infer<typeof cursorSchema> = saved?.cursor ?? {
        changedAt: new Date().toISOString()
      };
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      // Each page is an ordered, complete prefix. Preserve the exact microsecond cursor.
      for (let page = 0; page < 5; page++) {
        const changes = await client.getFieldValueChanges({
          fieldId,
          changedAfter: cursor.changedAt,
          afterId: cursor.afterId,
          orderBy: 'asc',
          limit: pageSize
        });
        if (changes.length > pageSize) throw invalidPage();
        if (changes.length === 0) break;
        for (const change of changes) {
          const parsed = eventSchema.safeParse({
            changeId: change.id,
            fieldId: change.field_id,
            entityId: change.entity_id,
            listEntryId: change.list_entry_id ?? null,
            action: actions[change.action_type],
            changedAt: change.changed_at,
            value: change.value
          });
          if (!parsed.success || parsed.data.fieldId !== fieldId) throw invalidPage();
          const from = timeKey(cursor.changedAt);
          const to = timeKey(parsed.data.changedAt);
          if (to < from || (to === from && change.id <= (cursor.afterId ?? 0)))
            throw invalidPage();
          cursor = { changedAt: parsed.data.changedAt, afterId: change.id };
          events.push({ payload: parsed.data, idempotencyKey: `${fieldId}:${change.id}` });
        }
      }
      return { events, updatedState: { tenantId, fieldId, cursor } };
    }
  })
  .routingMatchers(async ctx => [
    { tenantId: (await new AffinityClient(ctx.auth.token).whoAmI()).tenant.id }
  ])
  .build();

export const fieldValueChanged = SlateTrigger.create(spec, {
  key: 'field_value_changed',
  name: 'Field Value Changed'
})
  .triggerGroup(fieldValueEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['fieldId', 'entityId', 'listEntryId', 'action'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `field_value.${input.action}`,
    id: `${input.fieldId}:${input.changeId}`,
    output: input
  }))
  .build();
