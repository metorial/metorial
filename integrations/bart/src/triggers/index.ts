import {
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { BartClient } from '../lib/client';
import { bartText } from '../lib/response';
import { spec } from '../spec';

const eventSchema = z.object({
  advisoryId: z.string().min(1),
  station: z.string().min(1),
  advisoryType: z.enum(['DELAY', 'EMERGENCY']),
  description: z.string().min(1),
  smsText: z.string().optional(),
  posted: z.string().optional(),
  expires: z.string().optional()
});

const feedSchema = z.object({
  bsa: z.union([z.array(z.looseObject({})), z.looseObject({})])
});
const stateSchema = z.object({ seen: z.array(seenEntrySchema).max(1_000) });
const retentionMs = 7 * 86_400_000;

export const serviceAdvisories = triggerGroup(spec, {
  key: 'service_advisories',
  name: 'Service Advisories',
  description: 'Watch current BART delay and emergency advisories.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { seen } = parseWithServiceError(
        stateSchema,
        ctx.input.state ?? { seen: [] },
        'Invalid BART advisory checkpoint.'
      );
      const { bsa } = parseWithServiceError(
        feedSchema,
        await new BartClient(ctx.auth).getAdvisories(),
        'BART returned an invalid service advisory list.'
      );
      const now = Date.now();
      const cutoff = now - retentionMs;
      const known = new Map(seen.filter(entry => entry.at >= cutoff).map(e => [e.key, e]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      for (const row of Array.isArray(bsa) ? bsa : [bsa]) {
        const description = bartText(row.description).trim();
        // The API returns a bulletin-shaped placeholder instead of an empty list.
        if (
          !bartText(row.type) &&
          !bartText(row['@id']) &&
          /^(?:no advisories issued|no delays reported)\.?$/i.test(description)
        )
          continue;
        const payload = parseWithServiceError(
          eventSchema,
          {
            advisoryId: bartText(row['@id']).trim(),
            station: bartText(row.station).trim(),
            advisoryType: bartText(row.type),
            description,
            smsText: bartText(row.sms_text) || undefined,
            posted: bartText(row.posted) || undefined,
            expires: bartText(row.expires) || undefined
          },
          'BART returned a malformed service advisory.'
        );
        const key = seenEntryKey(payload.advisoryId);
        if (ctx.input.state != null && !known.has(key))
          events.push({ payload, idempotencyKey: payload.advisoryId });
        known.set(key, { key, at: now });
      }

      return {
        events,
        updatedState: {
          seen: pruneSeenEntries(known.values(), {
            cutoff,
            maxEntries: 1_000,
            onOverflow: dropped =>
              ctx.warn({ message: 'bart_advisory_checkpoint_full', dropped })
          })
        }
      };
    }
  })
  .routingMatchers(async () => [{ feed: 'bart.service_advisories' }])
  .build();

export const serviceAdvisoryPublished = SlateTrigger.create(spec, {
  key: 'service_advisory_published',
  name: 'Service Advisory Published',
  description: 'A delay or emergency advisory appears in the BART service feed.'
})
  .triggerGroup(serviceAdvisories)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['advisoryId', 'station', 'advisoryType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'service_advisory.published',
    id: input.advisoryId,
    output: input
  }))
  .build();
