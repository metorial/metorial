import {
  createApiServiceError,
  isApiErrorRecord,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { prooflyId } from '../lib/response';
import { spec } from '../spec';

let maxEntries = 1_000;
let resourceId = z.string().regex(/^\d{1,32}$/);
let selectionSchema = z.object({
  campaignId: resourceId.describe('Campaign containing the notification.'),
  notificationId: resourceId.describe('Notification that collects leads or conversions.')
});
let providerRow = z.object({
  type: z.string().min(1),
  date: z.string(),
  // Optional details; an empty value such as `[]` must not stop the whole feed.
  data: z.record(z.string(), z.unknown()).nullish().catch(undefined),
  url: z.string().nullish().catch(undefined),
  location: z
    .object({
      city: z.string().nullish(),
      country: z.string().nullish(),
      country_code: z.string().nullish()
    })
    .nullish()
    .catch(undefined)
});
let output = z.object({
  campaignId: resourceId,
  notificationId: resourceId,
  dataKey: z.string().min(1),
  dataType: z.string().min(1),
  collectedAt: z.string().min(1),
  pageUrl: z.string().optional(),
  city: z.string().optional(),
  country: z.string().optional(),
  countryCode: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional()
});
let eventSchema = output.extend({ source: z.literal('notification_data') });
let checkpoint = selectionSchema.extend({
  seen: z.array(seenEntrySchema).max(maxEntries),
  floor: seenEntrySchema.optional()
});
type SeenEntry = z.infer<typeof seenEntrySchema>;
type Event = z.infer<typeof eventSchema>;
let eventType = 'notification.data_created';
let eventId = (row: z.infer<typeof output>) =>
  `${eventType}:${row.notificationId}:${row.dataKey}`;
let connection = (token: string) => seenEntryKey(`proofly:connection:${token}`);

// Proofly's list rows have no documented ID. Key order within submitted JSON is not identity.
let fingerprint = (row: Record<string, unknown>) =>
  seenEntryKey(
    JSON.stringify(row, (_key, value: unknown) =>
      isApiErrorRecord(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map(key => [key, value[key]])
          )
        : value
    )
  );

let listOptions = (rows: Record<string, unknown>[], query: string | null, kind: string) => {
  let search = query?.trim().toLowerCase();
  return rows.flatMap(row => {
    let value = prooflyId(row.id, kind);
    if (!resourceId.safeParse(value).success) return [];
    let label = typeof row.name === 'string' && row.name.trim() ? row.name : value;
    return !search || label.toLowerCase().includes(search) || value.includes(search)
      ? [{ value, label }]
      : [];
  });
};

let rejectPageToken = (pageToken: unknown) => {
  if (pageToken != null)
    throw createApiServiceError('Proofly discovery does not support page tokens.');
};

export let notificationDataEvents = triggerGroup(spec, {
  key: 'notification_data',
  name: 'Notification Data',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    campaignId: {
      list: async ({ input, auth }) => {
        rejectPageToken(input.pageToken);
        let campaigns = await new Client({ token: auth.token }).listCampaigns();
        return {
          options: listOptions(campaigns, input.query, 'campaign'),
          nextPageToken: null
        };
      }
    },
    notificationId: {
      list: async ({ input, auth }) => {
        rejectPageToken(input.pageToken);
        let campaign = resourceId.safeParse(input.selection.campaignId);
        if (!campaign.success) return { options: [], nextPageToken: null };
        let notifications = await new Client({ token: auth.token }).getCampaignNotifications(
          campaign.data
        );
        return {
          options: listOptions(notifications, input.query, 'notification'),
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
        'Select a Proofly campaign and notification.'
      );
      let previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'The saved Proofly checkpoint is invalid.'
            );
      if (
        previous &&
        (previous.campaignId !== selected.campaignId ||
          previous.notificationId !== selected.notificationId)
      ) {
        throw createApiServiceError(
          'The Proofly checkpoint belongs to a different notification.'
        );
      }

      let client = new Client({ token: ctx.auth.token });
      if (!previous) {
        let notifications = await client.getCampaignNotifications(selected.campaignId);
        if (!notifications.some(row => String(row.id) === selected.notificationId)) {
          throw createApiServiceError(
            'The selected notification is not in this Proofly campaign.'
          );
        }
      }
      let rows = await client.getNotificationData(selected.notificationId);
      let known = new Map(previous?.seen.map(entry => [entry.key, entry]));
      let candidates = new Map<string, Event>();
      let merged = new Map(known);
      let floor = previous?.floor;
      for (let raw of rows) {
        let row = parseWithServiceError(
          providerRow,
          raw,
          'Proofly returned invalid notification data.'
        );
        // The documented timestamp is sortable without knowing the provider's timezone.
        // Appending Z provides a common ordering for the offset-free format.
        let at = Date.parse(
          row.date.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, '$1T$2Z')
        );
        if (!Number.isFinite(at))
          throw createApiServiceError('Proofly returned an invalid collection date.');
        let key = fingerprint(raw);
        if (
          merged.has(key) ||
          (floor && (at < floor.at || (at === floor.at && key > floor.key)))
        )
          continue;
        merged.set(key, { key, at });
        candidates.set(key, {
          ...selected,
          source: 'notification_data',
          dataKey: key,
          dataType: row.type,
          collectedAt: row.date,
          data: row.data ?? undefined,
          pageUrl: row.url ?? undefined,
          city: row.location?.city ?? undefined,
          country: row.location?.country ?? undefined,
          countryCode: row.location?.country_code ?? undefined
        });
      }
      let seen = pruneSeenEntries(merged.values(), {
        cutoff: Number.NEGATIVE_INFINITY,
        maxEntries,
        onOverflow: dropped =>
          ctx.warn(`proofly_poll_snapshot_limit: ${dropped} older rows omitted`)
      });
      let rankFloor: SeenEntry | undefined = merged.size > maxEntries ? seen.at(-1) : floor;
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
        updatedState: { ...selected, seen, floor: rankFloor }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ connection: connection(auth.token) }])
  .build();

export let notificationDataCreated = SlateTrigger.create(spec, {
  key: 'notification_data_created',
  name: 'Notification Data Created',
  description:
    'Triggers when a new lead or conversion appears in the selected Proofly notification.'
})
  .triggerGroup(notificationDataEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['campaignId', 'notificationId', 'dataType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { source: _, ...row } }) => ({
    type: eventType,
    id: eventId(row),
    output: row
  }))
  .build();
