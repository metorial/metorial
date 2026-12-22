import { anyOf, SlateTrigger, triggerGroup } from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { zapierServiceError } from '../lib/errors';
import { spec } from '../spec';

let pageSize = 100;
let maxPages = 10;
let maxZaps = pageSize * maxPages;
let zapId = z.string().min(1).max(128);
let date = z.iso
  .datetime({ offset: true })
  .refine(value => Number.isFinite(Date.parse(value)));
let snapshotSchema = z.object({
  zapId,
  updatedAt: date,
  lastSuccessfulRunAt: date.nullable()
});
let eventSchema = snapshotSchema.extend({
  eventType: z.literal('zap.last_success_changed'),
  title: z.string(),
  isEnabled: z.boolean()
});
let stateSchema = z.object({ zaps: z.array(snapshotSchema).max(maxZaps) });
let pageSchema = z.object({
  links: z.object({ next: z.string().min(1).max(2048).nullish() }),
  meta: z.object({ offset: z.number().int().nonnegative().optional() }),
  data: z
    .array(
      z.object({
        id: zapId,
        title: z.string(),
        isEnabled: z.boolean().default(true),
        updatedAt: date,
        lastSuccessfulRunDate: date.nullable()
      })
    )
    .max(pageSize)
});

// UTC-normalize the seconds while retaining the provider's sub-millisecond precision.
let dateKey = (value: string) => {
  let seconds = new Date(value).toISOString().slice(0, 19);
  let fraction = value.match(/\.(\d+)/)?.[1]?.replace(/0+$/, '') ?? '';
  return fraction ? `${seconds}.${fraction}` : seconds;
};
let newer = (current: string | null, previous: string | null) =>
  current !== null && (previous === null || dateKey(current) > dateKey(previous));
let eventId = (event: z.infer<typeof eventSchema>) => {
  if (!event.lastSuccessfulRunAt)
    throw zapierServiceError('The Classic Zap event is missing its timestamp.');
  return `${event.eventType}:${event.zapId}:${dateKey(event.lastSuccessfulRunAt)}Z`;
};

let nextOffset = (link: string, offset: number, returned: number) => {
  let url: URL;
  try {
    url = new URL(link, 'https://api.zapier.com/v2/zaps');
  } catch {
    throw zapierServiceError(
      'Zapier returned an invalid continuation for the Classic Zap inventory.'
    );
  }
  let raw = url.searchParams.get('offset');
  let next = raw && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (
    url.origin !== 'https://api.zapier.com' ||
    !['/v2/zaps', '/v2/zaps/'].includes(url.pathname) ||
    url.username ||
    url.password ||
    !Number.isSafeInteger(next) ||
    next <= offset ||
    next < offset + returned ||
    next > offset + pageSize
  ) {
    throw zapierServiceError(
      'Zapier returned an invalid continuation for the Classic Zap inventory.'
    );
  }
  return next;
};

export let zapActivity = triggerGroup(spec, {
  key: 'zap_activity',
  name: 'Classic Zap Activity',
  description:
    'Check the connected Zapier account for new latest successful runs on Classic Zaps.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (!ctx.auth.token)
        throw zapierServiceError('Connect a Zapier account to watch Classic Zaps.');
      let state = stateSchema.safeParse(ctx.input.state ?? { zaps: [] });
      if (!state.success)
        throw zapierServiceError('The saved Classic Zap snapshot is invalid.');
      let previous = new Map(state.data.zaps.map(zap => [zap.zapId, zap]));
      let current = new Map<string, z.infer<typeof snapshotSchema>>();
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let client = new Client(ctx.auth);
      let offset = 0;
      for (let page = 0; page < maxPages; page++) {
        let response: unknown = await client.getZaps({ offset, limit: pageSize });
        // The OpenAPI example wraps the offset/limit page in a singleton array.
        // Also accept an unwrapped page, as used by the Workflow API client.
        let parsed = pageSchema.safeParse(
          Array.isArray(response) && response.length === 1 ? response[0] : response
        );
        if (!parsed.success || (parsed.data.meta.offset ?? offset) !== offset) {
          throw zapierServiceError('Zapier returned an invalid Classic Zap page.');
        }
        for (let zap of parsed.data.data) {
          if (current.has(zap.id)) {
            throw zapierServiceError(
              'The Classic Zap inventory shifted during paging; the snapshot was not updated.'
            );
          }
          let old = previous.get(zap.id);
          let snapshot = {
            zapId: zap.id,
            // Some examples include microseconds. Preserve provider precision in
            // IDs and do not truncate timestamps via Date.toISOString().
            updatedAt: zap.updatedAt,
            lastSuccessfulRunAt: zap.lastSuccessfulRunDate
          };
          if (!old) {
            current.set(zap.id, snapshot);
            continue; // An unseen Zap may simply have become accessible.
          }
          let succeeded = newer(snapshot.lastSuccessfulRunAt, old.lastSuccessfulRunAt);
          current.set(zap.id, {
            zapId: zap.id,
            updatedAt: snapshot.updatedAt,
            lastSuccessfulRunAt: succeeded
              ? snapshot.lastSuccessfulRunAt
              : old.lastSuccessfulRunAt
          });
          if (!succeeded) continue;
          let payload = {
            ...snapshot,
            eventType: 'zap.last_success_changed' as const,
            title: zap.title,
            isEnabled: zap.isEnabled
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        if (!parsed.data.links.next) {
          return { events, updatedState: { zaps: [...current.values()] } };
        }
        // Follow only the continuation offset, never send credentials to a supplied URL.
        offset = nextOffset(parsed.data.links.next, offset, parsed.data.data.length);
      }
      ctx.warn({ message: 'zapier_zap_poll_page_limit' });
      throw zapierServiceError(
        'The Classic Zap inventory exceeded the page limit; the snapshot was not updated.'
      );
    }
  })
  // Polling runs within its own authenticated registration. The existing scopes
  // do not expose a user identity, and no webhook is routed to this group.
  .routingMatchers(async () => [])
  .build();

export let triggers = [
  SlateTrigger.create(spec, {
    key: 'zap_last_success_changed',
    name: 'Classic Zap Latest Success Changed',
    description: 'Receive a snapshot when a Classic Zap reports a more recent successful run.'
  })
    .triggerGroup(zapActivity)
    .scopes(anyOf('zap', 'zap:all', 'zap:account:all'))
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['zapId', 'isEnabled'])
    .matches(payload => {
      let parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.lastSuccessfulRunAt !== null;
    })
    .map(async ctx => ({
      type: 'zap.last_success_changed',
      id: eventId(ctx.input),
      output: ctx.input
    }))
    .build()
];
