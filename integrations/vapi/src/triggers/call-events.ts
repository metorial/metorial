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

const limit = 100;
const requestBudget = 64;
const retention = 7 * 24 * 60 * 60 * 1000;
const lag = 2 * 60 * 1000;
const id = z.string().min(1);
const date = z.iso.datetime({ offset: true });
const epoch = z.number().int().nonnegative();
const output = z.object({
  callId: id,
  orgId: id,
  assistantId: id.optional(),
  phoneNumberId: id.optional(),
  startedAt: date.optional(),
  endedAt: date.optional(),
  endedReason: z.string().optional(),
  status: z.literal('ended')
});
const row = z.object({
  id,
  orgId: id,
  updatedAt: date,
  assistantId: id.nullish(),
  phoneNumberId: id.nullish(),
  startedAt: date.nullish(),
  endedAt: date.nullish(),
  endedReason: z.string().nullish(),
  status: z.string().nullish()
});
const state = z.object({
  credentialScope: id,
  through: epoch,
  activatedAt: epoch,
  seen: z.array(z.object({ callId: id, emittedAt: epoch }))
});
const scope = (token: string, region = 'us') =>
  createHash('sha256').update(`${region}\0${token}`).digest('base64url');
const error = (message: string) =>
  createApiServiceError(message, { reason: 'vapi_polling_error' });

export const callEvents = triggerGroup(spec, {
  key: 'call_events',
  name: 'Call Events',
  description: 'Watch completed calls in your Vapi organization without changing server URLs.',
  eventSchema: output
})
  .routingMatchers(async ctx => [{ credentialScope: scope(ctx.auth.token, ctx.auth.region) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      const until = now - lag;
      const credentialScope = scope(ctx.auth.token, ctx.auth.region);
      const checkpoint =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              state,
              ctx.input.state,
              'The saved Vapi polling checkpoint is invalid.'
            );
      if (!checkpoint || checkpoint.credentialScope !== credentialScope) {
        return {
          events: [],
          updatedState: { credentialScope, through: now, activatedAt: now, seen: [] }
        };
      }
      if (until <= checkpoint.through) return { events: [] };
      const cutoff = now - retention;
      if (checkpoint.through < cutoff) ctx.warn('vapi_polling_outage_exceeds_lookback');
      const seen = new Map(
        checkpoint.seen
          .filter(entry => entry.emittedAt >= cutoff)
          .map(({ callId, emittedAt }) => [callId, emittedAt])
      );
      const client = new Client(ctx.auth.token, ctx.auth.region);
      const windows: [number, number][] = [[Math.max(checkpoint.through, cutoff), until]];
      const events: { payload: z.infer<typeof output>; idempotencyKey: string }[] = [];
      let requests = 0;
      let organization: string | undefined;
      let covered = windows[0]?.[0] ?? until;
      for (let window = windows.pop(); window; window = windows.pop()) {
        const [from, to] = window;
        if (++requests > requestBudget) {
          // Windows are read oldest first, so completed ones can be committed.
          if (covered > checkpoint.through) break;
          throw error(
            'Vapi call polling exceeded the query budget; the checkpoint was not advanced.'
          );
        }
        // Vapi has time filters but no cursor. Discard capped pages and split
        // the half-open interval before accepting any events in that range.
        const calls = parseWithServiceError(
          z.array(row),
          await client.listCalls({
            limit,
            updatedAtGe: new Date(from).toISOString(),
            updatedAtLt: new Date(to).toISOString()
          }),
          'Vapi returned an invalid call list.'
        );
        for (const call of calls) {
          const updated = Date.parse(call.updatedAt);
          if (updated < from || updated >= to)
            throw error('Vapi returned a call outside the requested time range.');
          if (organization && call.orgId !== organization)
            throw error('Vapi returned calls from inconsistent organizations.');
          organization = call.orgId;
        }
        if (calls.length >= limit) {
          if (to - from <= 1)
            throw error(
              'Too many Vapi calls share a timestamp; the checkpoint was not advanced.'
            );
          const split = from + Math.floor((to - from) / 2);
          windows.push([split, to], [from, split]);
          continue;
        }
        for (const call of calls) {
          if (call.status !== 'ended' || seen.has(call.id)) continue;
          if (call.endedAt && Date.parse(call.endedAt) < checkpoint.activatedAt) continue;
          seen.set(call.id, now);
          events.push({
            idempotencyKey: call.id,
            payload: {
              callId: call.id,
              orgId: call.orgId,
              assistantId: call.assistantId ?? undefined,
              phoneNumberId: call.phoneNumberId ?? undefined,
              startedAt: call.startedAt ?? undefined,
              endedAt: call.endedAt ?? undefined,
              endedReason: call.endedReason ?? undefined,
              status: 'ended'
            }
          });
        }
        covered = to;
      }
      return {
        events,
        updatedState: {
          credentialScope,
          through: covered,
          activatedAt: checkpoint.activatedAt,
          seen: [...seen].map(([callId, emittedAt]) => ({ callId, emittedAt }))
        }
      };
    }
  })
  .build();

export const callEnded = SlateTrigger.create(spec, {
  key: 'call_ended',
  name: 'Call Ended',
  description: 'A Vapi call ended. Includes the outcome reported in the call record.'
})
  .triggerGroup(callEvents)
  .input(output)
  .output(output)
  .eventAttributes(['callId', 'orgId', 'assistantId', 'phoneNumberId', 'endedReason'])
  .matches(value => output.safeParse(value).success)
  .map(async ctx => ({ type: 'call.ended', id: ctx.input.callId, output: ctx.input }))
  .build();
