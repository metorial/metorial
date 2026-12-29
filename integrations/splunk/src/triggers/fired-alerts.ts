import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createSplunkClient } from '../lib/helpers';
import { spec } from '../spec';

const segment = z
  .string()
  .min(1)
  .max(200)
  .refine(
    value =>
      !['.', '..', '-'].includes(value) &&
      !/[/\\]/u.test(value) &&
      !Array.from(value).some(char => char.charCodeAt(0) < 32),
    'Enter an exact Splunk namespace or saved-search name, not a wildcard or path.'
  );
const selectionSchema = z.object({
  owner: segment.describe('Saved search owner, or nobody for an app-owned search'),
  app: segment.describe('Exact Splunk app ID'),
  searchName: segment.describe('Exact saved search name')
});
const output = selectionSchema.extend({
  alertId: z.string().min(1).max(512),
  searchId: z.string().min(1).max(512),
  triggeredAt: z.number().int().nonnegative(),
  alertType: z.string(),
  severity: z.number().int().nonnegative()
});
const event = output.extend({ serverId: z.string().min(1).max(128) });
const feed = z.object({
  entry: z
    .array(
      z.object({
        name: output.shape.alertId,
        author: z.string().optional(),
        links: z.object({ savedsearch: z.string() }),
        content: z.object({
          savedsearch_name: z.string(),
          sid: output.shape.searchId,
          trigger_time: z
            .union([z.number(), z.string().regex(/^\d+$/)])
            .transform(Number)
            .pipe(z.number().int().nonnegative()),
          alert_type: output.shape.alertType,
          severity: z
            .union([z.number(), z.string().regex(/^\d+$/)])
            .transform(Number)
            .pipe(z.number().int().nonnegative())
        })
      })
    )
    .max(10_000),
  paging: z.object({ total: z.number().int().nonnegative(), offset: z.literal(0) }),
  messages: z.array(z.object({ type: z.string() })).optional()
});
const checkpoint = selectionSchema.extend({
  serverId: event.shape.serverId,
  from: z.number().int().nonnegative()
});
const eventId = (e: z.infer<typeof event>) =>
  JSON.stringify([e.serverId, e.owner, e.app, e.searchName, e.alertId]);
const savedSearchOwner = (link: string, selected: z.infer<typeof selectionSchema>) => {
  // Splunk documents a namespace-qualified savedsearch link. Inspect its path;
  // do not follow it or send credentials to any returned host.
  try {
    const [root, namespace, owner, app, saved, searches, name, extra] = new URL(
      link,
      'https://splunk.invalid'
    ).pathname
      .split('/')
      .map(decodeURIComponent);
    const matches =
      root === '' &&
      namespace === 'servicesNS' &&
      app === selected.app &&
      saved === 'saved' &&
      searches === 'searches' &&
      name === selected.searchName &&
      extra === undefined;
    return matches ? owner : undefined;
  } catch {
    return undefined;
  }
};

export const firedAlerts = triggerGroup(spec, {
  key: 'fired_alerts',
  name: 'Fired Alert Records',
  eventSchema: event,
  selectionSchema
})
  .routingMatchers(async ctx => {
    const info = await createSplunkClient(ctx).getServerInfo();
    return [
      {
        serverId: parseWithServiceError(
          event.shape.serverId,
          info.guid,
          'Splunk did not return a server GUID.'
        )
      }
    ];
  })
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const selected = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Invalid Splunk saved search selection.'
      );
      const client = createSplunkClient(ctx);
      const serverId = parseWithServiceError(
        event.shape.serverId,
        (await client.getServerInfo()).guid,
        'Splunk did not return a server GUID.'
      );
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Splunk fired alert checkpoint.'
            );
      if (
        saved &&
        (saved.serverId !== serverId ||
          saved.owner !== selected.owner ||
          saved.app !== selected.app ||
          saved.searchName !== selected.searchName)
      ) {
        throw createApiServiceError(
          'The Splunk fired alert checkpoint belongs to a different server or saved search.'
        );
      }
      const now = Math.floor(Date.now() / 1000);
      if (!saved)
        return { events: [], updatedState: { ...selected, serverId, from: now + 1 } };
      const result = parseWithServiceError(
        feed,
        await client.listFiredAlertInstances(
          selected.owner,
          selected.app,
          selected.searchName
        ),
        'Invalid Splunk fired alert response.'
      );
      if (
        result.paging.total !== result.entry.length ||
        result.messages?.some(msg =>
          ['WARN', 'ERROR', 'FATAL'].includes(msg.type.toUpperCase())
        )
      ) {
        throw createApiServiceError(
          'Splunk did not return a complete fired alert feed. Shorten the alert retention of this saved search.'
        );
      }
      const to = now - 60;
      if (to < saved.from) return { events: [] };
      const events = new Map<
        string,
        { payload: z.infer<typeof event>; idempotencyKey: string }
      >();
      for (const record of result.entry) {
        const owner = savedSearchOwner(record.links.savedsearch, selected);
        if (
          (owner !== selected.owner && owner !== 'nobody') ||
          record.content.savedsearch_name !== selected.searchName
        ) {
          throw createApiServiceError(
            'Splunk returned a fired alert for a different saved search.'
          );
        }
        // A shared search links to nobody. Only its author can match a named selection.
        if (owner !== selected.owner && record.author !== selected.owner) {
          ctx.warn('splunk_fired_alert_owner_mismatch');
          continue;
        }
        const content = record.content;
        if (content.trigger_time < saved.from || content.trigger_time > to) continue;
        const payload = {
          ...selected,
          serverId,
          alertId: record.name,
          searchId: content.sid,
          triggeredAt: content.trigger_time,
          alertType: content.alert_type,
          severity: content.severity
        };
        const idempotencyKey = eventId(payload);
        events.set(idempotencyKey, { payload, idempotencyKey });
      }
      return {
        events: [...events.values()],
        updatedState: { ...selected, serverId, from: to + 1 }
      };
    }
  })
  .build();

export const alertFired = SlateTrigger.create(spec, {
  key: 'alert_fired',
  name: 'Alert Fired',
  description: 'Fires for a retained triggered alert record from the selected saved search.'
})
  .triggerGroup(firedAlerts)
  .input(event)
  .output(output)
  .eventAttributes(['app', 'searchName', 'alertType', 'severity'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'alert.fired',
    id: eventId(input),
    output: output.parse(input)
  }))
  .build();
