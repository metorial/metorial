import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const window = 30 * 24 * 3_600_000;
const maxPages = 50;
const pending = ['queued', 'processing'];
const text = z.string().nullish();
const letter = z.object({
  id: z.string(),
  status: z.string(),
  description: text,
  mail_class: text,
  sandbox: z.boolean().nullish(),
  created_at: z.string(),
  updated_at: text,
  delivery: z
    .object({
      status: text,
      tracking_number: text,
      expected_delivery_date: text
    })
    .nullish()
});
const pageSchema = z.object({
  data: z.array(letter),
  has_more: z.boolean().nullish(),
  next_cursor: text
});
const outputSchema = z.object({
  letterId: z.string(),
  status: z.string(),
  deliveryStatus: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  expectedDeliveryDate: z.string().nullable(),
  description: z.string().nullable(),
  mailClass: z.string().nullable(),
  sandbox: z.boolean().nullable(),
  createdAt: z.string(),
  updatedAt: z.string().nullable()
});
const stateSchema = z.object({
  letters: z.array(z.tuple([z.string(), z.string(), z.number()]))
});

export const letterEvents = triggerGroup(spec, {
  key: 'letter_events',
  name: 'Letter Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved DocuPost letter checkpoint is invalid.'
            );
      const from = Date.now() - window;
      const client = new Client(ctx.auth);
      const known = new Map(
        state?.letters
          .filter(([, , created]) => created >= from)
          .map(([id, status, created]) => [id, { status, created }])
      );
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        const response = parseWithServiceError(
          pageSchema,
          await client.listLetters({
            created_after: new Date(from).toISOString(),
            limit: 100,
            cursor
          }),
          'DocuPost returned an invalid letter list.'
        );
        for (const item of response.data) {
          const deliveryStatus = item.delivery?.status ?? null;
          const status = `${item.status}:${deliveryStatus ?? ''}`;
          const previous = known.get(item.id)?.status;
          known.set(item.id, { status, created: Date.parse(item.created_at) || from });
          if (!state || previous === status) continue;
          // A letter first seen while still waiting has not changed yet.
          if (previous === undefined && !deliveryStatus && pending.includes(item.status))
            continue;
          events.push({
            idempotencyKey: `${item.id}:${status}`,
            payload: {
              letterId: item.id,
              status: item.status,
              deliveryStatus,
              trackingNumber: item.delivery?.tracking_number ?? null,
              expectedDeliveryDate: item.delivery?.expected_delivery_date ?? null,
              description: item.description ?? null,
              mailClass: item.mail_class ?? null,
              sandbox: item.sandbox ?? null,
              createdAt: item.created_at,
              updatedAt: item.updated_at ?? null
            }
          });
        }
        cursor = response.has_more ? (response.next_cursor ?? undefined) : undefined;
        if (!cursor) break;
      }
      if (cursor)
        ctx.warn({
          message: 'Some DocuPost letters were not checked because of the page limit.',
          reason: 'docupost_letter_limit'
        });
      return {
        events,
        updatedState: {
          letters: [...known].map(([id, value]) => [id, value.status, value.created])
        }
      };
    }
  })
  .build();

export const letterStatusChanged = SlateTrigger.create(spec, {
  key: 'letter_status_changed',
  name: 'Letter Status Changed',
  description: 'Occurs when the processing or delivery status of a letter changes.'
})
  .triggerGroup(letterEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['letterId', 'status'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'letter.status_changed',
    id: `${input.letterId}:${input.status}:${input.deliveryStatus ?? ''}`,
    output: input
  }))
  .build();
