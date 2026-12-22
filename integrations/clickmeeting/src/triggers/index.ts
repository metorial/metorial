import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  roomId: z.string().regex(/^\d+$/).describe('Room ID of the meeting or webinar to watch.')
});
const stateSchema = z.object({ roomId: z.string(), lastId: z.number().int().nonnegative() });
const registrationSchema = z.object({
  id: z.coerce.number().int().positive(),
  email: z.string().nullish(),
  visitor_nickname: z.string().nullish(),
  registration_date: z.string().nullish(),
  session_id: z.union([z.number(), z.string()]).nullish(),
  fields: z.record(z.string(), z.unknown()).nullish().catch(null)
});
const eventSchema = z.object({
  registrationId: z.number(),
  roomId: z.string(),
  sessionId: z.string().nullable(),
  email: z.string().nullable(),
  nickname: z.string().nullable(),
  registeredAt: z.string().nullable(),
  fields: z.record(z.string(), z.unknown())
});

export const registrationEvents = triggerGroup(spec, {
  key: 'registration_events',
  name: 'Registration Events',
  description: 'Watch for new registrations in one meeting or webinar room.',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ({ auth }) => [{ credential: seenEntryKey(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const chosen = selectionSchema.safeParse(ctx.input.selection);
      if (!chosen.success) throw createApiServiceError('Select a ClickMeeting room to watch.');
      const { roomId } = chosen.data;
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved ClickMeeting checkpoint is invalid.'
            );
      if (state && state.roomId !== roomId)
        throw createApiServiceError('The saved checkpoint belongs to another room.');

      const client = new Client({ token: ctx.auth.token });
      const rows = await client.getRegistrations(roomId, 'all');
      let lastId = state?.lastId ?? 0;
      const events: { idempotencyKey: string; payload: z.infer<typeof eventSchema> }[] = [];
      for (const raw of rows) {
        const row = registrationSchema.safeParse(raw);
        if (!row.success || row.data.id <= (state?.lastId ?? 0)) continue;
        lastId = Math.max(lastId, row.data.id);
        if (!state) continue;
        events.push({
          idempotencyKey: `${roomId}:${row.data.id}`,
          payload: {
            registrationId: row.data.id,
            roomId,
            sessionId: row.data.session_id == null ? null : String(row.data.session_id),
            email: row.data.email ?? null,
            nickname: row.data.visitor_nickname ?? null,
            registeredAt: row.data.registration_date ?? null,
            fields: row.data.fields ?? {}
          }
        });
      }
      return { events, updatedState: { roomId, lastId } };
    }
  })
  .build();

export const registrationCreated = SlateTrigger.create(spec, {
  key: 'registration_created',
  name: 'Registration Created'
})
  .triggerGroup(registrationEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['roomId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'registration.created',
    id: String(input.registrationId),
    output: input
  }))
  .build();
