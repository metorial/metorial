import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let eventId = z.string().regex(/^[0-9]{1,32}$/);
let selectionSchema = z.object({
  eventId: eventId.describe('Evenium event ID from List Events.')
});
let timestamp = z.string().datetime({ offset: true });
let outputSchema = z.object({
  eventId,
  contactId: z.string().min(1),
  lastUpdate: timestamp,
  status: z.string().optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  categoryLabel: z.string().optional()
});
let eventSchema = outputSchema.extend({ id: z.string() });
let maxWindowMs = 60 * 60_000;
let minWindowMs = 1; // Evenium guest timestamps are expressed in milliseconds.
let stateSchema = z.object({
  version: z.literal(1),
  eventId,
  through: timestamp,
  retryWindowMs: z.number().int().min(minWindowMs).max(maxWindowMs).optional()
});
// The organizer reference lists guests under `guests` (§5.10) and under `guest`, with a
// bare object for a single match (§2.5).
let guestList = z.union([z.array(z.unknown()), z.looseObject({}).transform(guest => [guest])]);
let pageSchema = z.object({
  firstResult: z.union([z.number(), z.string().regex(/^\d+$/)]).transform(Number),
  more: z
    .union([z.boolean(), z.literal('true'), z.literal('false')])
    .transform(flag => flag === true || flag === 'true'),
  guests: guestList.optional(),
  guest: guestList.optional()
});

let pageSize = 100;
let maxProbes = 4;
let indexingDelayMs = 2 * 60_000;

export let guests = triggerGroup(spec, {
  key: 'guests',
  name: 'Evenium Guests',
  description: 'Watch guest updates for a selected Evenium event.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let selection = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an Evenium event.'
      );
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: {
            version: 1,
            eventId: selection.eventId,
            through: new Date(Date.now()).toISOString()
          }
        };
      }

      let state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Evenium guest checkpoint.'
      );
      if (state.eventId !== selection.eventId)
        throw createApiServiceError(
          'The guest checkpoint belongs to a different Evenium event.'
        );
      let start = Date.parse(state.through);
      let end = Math.min(
        start + (state.retryWindowMs ?? maxWindowMs),
        Date.now() - indexingDelayMs
      );
      if (end <= start) return { events: [] };
      let client = new Client(ctx.auth.token);
      for (let probe = 0; probe < maxProbes; probe++) {
        // Include the end millisecond even if the API implements `until` as exclusive.
        // Only accept (start, end] below so repeated boundary rows cannot be emitted.
        let result = await client.listGuests(selection.eventId, {
          since: state.through,
          until: new Date(end + 1).toISOString(),
          firstResult: 0,
          maxResults: pageSize
        });
        let metadata = parseWithServiceError(
          pageSchema,
          result.raw,
          'Invalid Evenium guest page.'
        );
        let listed = metadata.guests ?? metadata.guest;
        if (
          metadata.firstResult !== 0 ||
          listed?.length !== result.guests.length ||
          result.guests.length > pageSize ||
          (metadata.more && result.guests.length === 0)
        )
          throw createApiServiceError('Evenium returned an inconsistent guest page.');

        // A guest can move out of this window between requests when its lastUpdate changes.
        // Reading a later offset could then skip a guest. Re-query a strictly smaller range.
        if (metadata.more) {
          if (end - start <= minWindowMs)
            throw createApiServiceError(
              'The smallest Evenium guest update window exceeds one provider page.'
            );
          end = start + Math.max(minWindowMs, Math.floor((end - start) / 2));
          continue;
        }

        let events = new Map<string, z.infer<typeof eventSchema>>();
        for (let guest of result.guests) {
          let output = parseWithServiceError(
            outputSchema,
            guest,
            'An Evenium guest has invalid update data.'
          );
          if (output.eventId !== selection.eventId)
            throw createApiServiceError(
              'Evenium returned a guest belonging to another event.'
            );
          let updated = Date.parse(output.lastUpdate);
          if (updated <= start || updated > end) continue;
          let lastUpdate = new Date(updated).toISOString();
          let id = JSON.stringify([output.eventId, output.contactId, lastUpdate]);
          events.set(id, { ...output, lastUpdate, id });
        }
        return {
          events: [...events.values()].map(payload => ({
            idempotencyKey: payload.id,
            payload
          })),
          updatedState: {
            version: 1,
            eventId: state.eventId,
            through: new Date(end).toISOString()
          }
        };
      }
      return {
        events: [],
        updatedState: { ...state, retryWindowMs: end - start }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    {
      organizer: createHash('sha256')
        .update('evenium:polling:')
        .update(auth.token)
        .digest('hex')
    }
  ])
  .build();

export let guestUpdated = SlateTrigger.create(spec, {
  key: 'guest_updated',
  name: 'Guest Updated',
  description: 'A guest was added or changed in the selected event.'
})
  .triggerGroup(guests)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['eventId', 'contactId', 'status'])
  .matches(input => eventSchema.safeParse(input).success)
  .map(async ({ input: { id, ...output } }) => ({ id, type: 'guest.updated', output }))
  .build();
