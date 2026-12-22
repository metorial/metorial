import { createApiServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';
import { pollWindow } from './window';

const eventSchema = z.object({
  notificationId: z.string(),
  objectId: z.string(),
  objectType: z.string(),
  notifiedAt: z.string(),
  ruleName: z.string().optional(),
  rulesetId: z.string().optional(),
  rulesetName: z.string().optional(),
  tags: z.array(z.string()).optional(),
  sourceCountry: z.string().optional()
});
const text = z.string().nullish().catch(undefined);
const row = z.looseObject({
  id: z.string().min(1),
  type: z.string().min(1),
  context_attributes: z.looseObject({
    notification_id: z.coerce.string().min(1),
    notification_date: z.number().positive(),
    tags: z.array(z.string()).optional().catch(undefined),
    hunting_info: z
      .looseObject({ rule_name: text, source_country: text })
      .nullish()
      .catch(undefined),
    sources: z
      .array(z.looseObject({ id: text, label: text }))
      .nullish()
      .catch(undefined)
  })
});

export const huntingEvents = triggerGroup(spec, {
  key: 'livehunt_notifications',
  name: 'Livehunt Notifications',
  description:
    'Matches from your Livehunt YARA rulesets. Requires a premium (VirusTotal Enterprise) API key.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ connection: seenEntryKey(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      return pollWindow({
        state: ctx.input.state,
        scope: seenEntryKey(ctx.auth.token),
        overlap: 60 * 60_000,
        pages: 25,
        read: async ({ from, cursor }) => {
          const page = await client.listHuntingNotifications(
            new Date(from).toISOString().slice(0, 19),
            cursor
          );
          const parsed = z
            .object({
              data: z.array(z.unknown()),
              meta: z.looseObject({ cursor: z.string().nullish() }).nullish()
            })
            .safeParse(page);
          if (!parsed.success)
            throw createApiServiceError('VirusTotal returned an invalid notification list.');
          const rows = parsed.data.data.flatMap(value => {
            const item = row.safeParse(value);
            if (!item.success) return [];
            const { id, type, context_attributes: context } = item.data;
            const at = context.notification_date * 1000;
            return [
              {
                key: context.notification_id,
                at,
                payload: {
                  notificationId: context.notification_id,
                  objectId: id,
                  objectType: type,
                  notifiedAt: new Date(at).toISOString(),
                  ruleName: context.hunting_info?.rule_name ?? undefined,
                  rulesetId: context.sources?.[0]?.id ?? undefined,
                  rulesetName: context.sources?.[0]?.label ?? undefined,
                  tags: context.tags,
                  sourceCountry: context.hunting_info?.source_country ?? undefined
                }
              }
            ];
          });
          return { rows, next: parsed.data.meta?.cursor || undefined };
        }
      });
    }
  })
  .build();

export const livehuntMatch = SlateTrigger.create(spec, {
  key: 'livehunt_match',
  name: 'Livehunt Match',
  description:
    'A Livehunt ruleset matched a file, URL, domain, or IP address. Requires a premium API key.'
})
  .triggerGroup(huntingEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['rulesetId', 'ruleName', 'objectType'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'livehunt.match',
    id: input.notificationId,
    output: input
  }))
  .build();
