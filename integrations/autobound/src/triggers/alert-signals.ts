import {
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { AutoboundClient } from '../lib/client';
import { spec } from '../spec';

const maxPagesPerAlert = 10;
// The pull API only reaches back 50 sends.
const maxBaselinePages = 50;
// Accounts with many alerts are covered over several polls, continuing at the next alert.
const requestBudget = 400;

const signalSchema = z.looseObject({
  id: z.string().min(1),
  type: z.string().nullish(),
  subtype: z.string().nullish(),
  headline: z.string().nullish(),
  summary: z.string().nullish(),
  url: z.string().nullish(),
  detectedAt: z.string().nullish(),
  company: z
    .looseObject({ name: z.string().nullish(), domain: z.string().nullish() })
    .nullish(),
  contact: z
    .looseObject({
      name: z.string().nullish(),
      title: z.string().nullish(),
      email: z.string().nullish()
    })
    .nullish()
});
const eventSchema = z.object({
  alertId: z.string(),
  alertName: z.string().nullable(),
  signal: signalSchema
});
const alertsSchema = z.looseObject({
  alerts: z.array(z.looseObject({ id: z.string().min(1), name: z.string().nullish() }))
});
const pageSchema = z.looseObject({
  signals: z.array(signalSchema),
  cursor: z.string().nullish(),
  has_more: z.boolean().nullish()
});
const stateSchema = z.object({
  cursors: z.record(z.string(), z.string().nullable()),
  next: z.string().optional(),
  baseline: z.boolean().optional()
});

export let alertEvents = triggerGroup(spec, {
  key: 'alert_events',
  name: 'Alert Events',
  eventSchema
})
  .routingMatchers(async ctx => [
    { connection: seenEntryKey(ctx.auth.signalToken || ctx.auth.token) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? undefined
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Autobound alert checkpoint is invalid.'
            );
      let client = new AutoboundClient(ctx.auth.token, ctx.auth.signalToken);
      let { alerts } = parseWithServiceError(
        alertsSchema,
        await client.listAlerts(),
        'Autobound returned an invalid alert list.'
      );
      let cursors: Record<string, string | null> = {};
      let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

      let baseline = state ? (state.baseline ?? false) : true;
      for (let alert of alerts) {
        let saved = state?.cursors[alert.id];
        if (saved !== undefined) cursors[alert.id] = saved;
      }
      let first = Math.max(
        0,
        alerts.findIndex(alert => alert.id === state?.next)
      );
      let requests = 0;
      let next: string | undefined;
      let limited = false;

      for (let alert of alerts.slice(first)) {
        if (requests >= requestBudget) {
          next = alert.id;
          ctx.warn('autobound_alerts_continue_next_poll');
          break;
        }
        let cursor = state?.cursors[alert.id] ?? null;
        // The first check must reach the newest send, or later checks deliver history.
        let known = state && (!baseline || state.cursors[alert.id] !== undefined);
        let pages = known ? maxPagesPerAlert : maxBaselinePages;
        for (let page = 0; page < pages; page++) {
          requests++;
          let response: unknown;
          try {
            response = await client.getAlertSignals(alert.id, cursor ?? undefined);
          } catch (error) {
            // Requests per minute are limited, per plan: https://signals.autobound.ai/v1/openapi.json
            // Keep what this poll already read instead of repeating it into the same limit.
            if (getUpstreamErrorStatus(error) !== 429 || requests === 1) throw error;
            limited = true;
            break;
          }
          let result = parseWithServiceError(
            pageSchema,
            response,
            'Autobound returned invalid alert signals.'
          );
          if (known) {
            for (let signal of result.signals) {
              events.push({
                payload: { alertId: alert.id, alertName: alert.name ?? null, signal },
                idempotencyKey: `${alert.id}:${signal.id}`
              });
            }
          }
          cursor = result.cursor ?? cursor;
          if (!result.has_more) break;
        }
        if (limited) {
          // A half-read baseline is not saved, so its older sends are never delivered.
          if (known) cursors[alert.id] = cursor;
          next = alert.id;
          ctx.warn('autobound_alerts_continue_next_poll');
          break;
        }
        cursors[alert.id] = cursor;
      }

      let progress = next ? { next, ...(baseline ? { baseline } : {}) } : {};
      return { events, updatedState: { cursors, ...progress } };
    }
  })
  .build();

export let alertSignalReceived = SlateTrigger.create(spec, {
  key: 'alert_signal_received',
  name: 'Alert Signal Received'
})
  .triggerGroup(alertEvents)
  .input(eventSchema)
  .output(
    z.object({
      alertId: z.string(),
      alertName: z.string().nullable(),
      signalId: z.string(),
      signalType: z.string().nullable(),
      signalSubtype: z.string().nullable(),
      headline: z.string().nullable(),
      summary: z.string().nullable(),
      sourceUrl: z.string().nullable(),
      detectedAt: z.string().nullable(),
      companyName: z.string().nullable(),
      companyDomain: z.string().nullable(),
      contactName: z.string().nullable(),
      contactTitle: z.string().nullable(),
      contactEmail: z.string().nullable()
    })
  )
  .matches(() => true)
  .map(async ({ input: { alertId, alertName, signal } }) => ({
    type: 'signal.received',
    id: `${alertId}:${signal.id}`,
    output: {
      alertId,
      alertName,
      signalId: signal.id,
      signalType: signal.type ?? null,
      signalSubtype: signal.subtype ?? null,
      headline: signal.headline ?? null,
      summary: signal.summary ?? null,
      sourceUrl: signal.url ?? null,
      detectedAt: signal.detectedAt ?? null,
      companyName: signal.company?.name ?? null,
      companyDomain: signal.company?.domain ?? null,
      contactName: signal.contact?.name ?? null,
      contactTitle: signal.contact?.title ?? null,
      contactEmail: signal.contact?.email ?? null
    }
  }))
  .build();
