import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let maxEntries = 1_000;
let promotionId = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine(id => id !== '.' && id !== '..');
let selectionSchema = z.object({
  promotionId: promotionId.describe('Promotion to watch for new leads.')
});
let output = z.object({
  promotionId,
  leadId: z.string().min(1),
  createdAt: z.string().optional(),
  email: z.string().optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  fullName: z.string().optional(),
  phone: z.string().optional(),
  additionalFields: z.record(z.string(), z.unknown()).optional()
});
let eventSchema = output.extend({ source: z.literal('promotion_lead') });
let checkpoint = selectionSchema.extend({
  seen: z.array(seenEntrySchema).max(maxEntries),
  floor: seenEntrySchema.optional()
});
type Event = z.infer<typeof eventSchema>;
let eventType = 'lead.created';
let eventId = (row: z.infer<typeof output>) =>
  `${eventType}:${encodeURIComponent(row.promotionId)}:${encodeURIComponent(row.leadId)}`;
let connection = (token: string) => seenEntryKey(`rafflys:connection:${token}`);

export let promotionLeadEvents = triggerGroup(spec, {
  key: 'promotion_leads',
  name: 'Promotion Leads',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    promotionId: {
      list: async ({ input, auth }) => {
        if (input.pageToken != null) {
          throw createApiServiceError(
            'Rafflys promotion discovery does not support page tokens.'
          );
        }
        let query = input.query?.trim().toLowerCase();
        let promotions = await new Client({ token: auth.token }).listPromotions();
        return {
          options: promotions
            .filter(
              row =>
                !query ||
                row.name.toLowerCase().includes(query) ||
                String(row.id).toLowerCase().includes(query)
            )
            .map(row => ({ value: String(row.id), label: row.name || String(row.id) })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let selected = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Rafflys promotion.'
      );
      let previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'The saved Rafflys checkpoint is invalid.'
            );
      if (previous && previous.promotionId !== selected.promotionId) {
        throw createApiServiceError(
          'The Rafflys checkpoint belongs to a different promotion.'
        );
      }
      let rows = await new Client({ token: ctx.auth.token }).getPromotionLeads(
        selected.promotionId
      );
      let merged = new Map(previous?.seen.map(entry => [entry.key, entry]));
      let candidates = new Map<string, Event>();
      let floor = previous?.floor;
      for (let {
        id,
        created,
        created_at,
        email,
        firstName,
        lastName,
        fullName,
        phone,
        ...rest
      } of rows) {
        let createdAt = created ?? (typeof created_at === 'string' ? created_at : undefined);
        let payload = {
          ...selected,
          source: 'promotion_lead' as const,
          leadId: String(id),
          createdAt,
          email,
          firstName,
          lastName,
          fullName,
          phone,
          additionalFields: Object.keys(rest).length ? rest : undefined
        };
        let timestamp =
          createdAt === undefined
            ? Number.NaN
            : Date.parse(
                createdAt.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, '$1T$2Z')
              );
        // Undated leads still work below the checkpoint limit; prefer dated records once full.
        let at = Number.isFinite(timestamp) ? timestamp : Number.MIN_SAFE_INTEGER;
        let key = seenEntryKey(eventId(payload));
        if (
          merged.has(key) ||
          (floor && (at < floor.at || (at === floor.at && key > floor.key)))
        )
          continue;
        merged.set(key, { key, at });
        candidates.set(key, payload);
      }
      let seen = pruneSeenEntries(merged.values(), {
        cutoff: Number.NEGATIVE_INFINITY,
        maxEntries,
        onOverflow: dropped =>
          ctx.warn(`rafflys_poll_snapshot_limit: ${dropped} older rows omitted`)
      });
      let events = previous
        ? seen
            .slice()
            .reverse()
            .flatMap(({ key }) => {
              let payload = candidates.get(key);
              return payload ? [{ payload, idempotencyKey: eventId(payload) }] : [];
            })
        : [];
      return {
        events,
        updatedState: {
          ...selected,
          seen,
          floor: merged.size > maxEntries ? seen.at(-1) : floor
        }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ connection: connection(auth.token) }])
  .build();

export let leadCreated = SlateTrigger.create(spec, {
  key: 'lead_created',
  name: 'Lead Created',
  description: 'Triggers when a new lead appears in the selected Rafflys promotion.'
})
  .triggerGroup(promotionLeadEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['promotionId', 'leadId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { source: _, ...row } }) => ({
    type: eventType,
    id: eventId(row),
    output: row
  }))
  .build();
