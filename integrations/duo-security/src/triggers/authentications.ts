import { createApiServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { DuoClient } from '../lib/client';
import { spec } from '../spec';
import { pollWindow } from './window';

const eventSchema = z.object({
  txid: z.string(),
  result: z.enum(['denied', 'fraud']),
  occurredAt: z.string(),
  reason: z.string().optional(),
  factor: z.string().optional(),
  username: z.string().optional(),
  userKey: z.string().optional(),
  email: z.string().optional(),
  applicationName: z.string().optional(),
  applicationKey: z.string().optional(),
  accessDeviceIp: z.string().optional()
});
const text = z.string().nullish().catch(undefined);
const named = z.looseObject({ name: text, key: text, ip: text }).nullish().catch(undefined);
const row = z.looseObject({
  txid: z.string().min(1),
  result: z.enum(['denied', 'fraud']),
  timestamp: z.number().positive(),
  reason: text,
  factor: text,
  email: text,
  user: named,
  application: named,
  access_device: named
});

export const authenticationEvents = triggerGroup(spec, {
  key: 'authentication_events',
  name: 'Authentication Events',
  description:
    'Denied and fraudulent authentications. Requires the Grant read log Admin API permission.',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    { connection: seenEntryKey(`${auth.apiHostname}:${auth.integrationKey}`) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new DuoClient({
        integrationKey: ctx.auth.integrationKey,
        secretKey: ctx.auth.secretKey,
        apiHostname: ctx.auth.apiHostname,
        signingVersion: ctx.auth.signingVersion
      });
      return pollWindow({
        state: ctx.input.state,
        scope: seenEntryKey(`${ctx.auth.apiHostname}:${ctx.auth.integrationKey}`),
        overlap: 60 * 60_000,
        lag: 2 * 60_000,
        // The log endpoint allows two requests per minute.
        pages: 2,
        read: async ({ from, until, cursor }) => {
          if (from >= until) return { rows: [] };
          const [result = 'denied', offset] = (cursor ?? 'denied|').split('|');
          const { response } = await client.getAuthenticationLogsV2({
            mintime: String(from),
            maxtime: String(until),
            limit: 500,
            sort: 'ts:asc',
            results: result,
            nextOffset: offset ? offset.split(',') : undefined
          });
          if (!Array.isArray(response?.authlogs))
            throw createApiServiceError('Duo returned an invalid authentication log.');
          const rows = response.authlogs.flatMap((value: unknown) => {
            const parsed = row.safeParse(value);
            if (!parsed.success) return [];
            const { data } = parsed;
            const at = data.timestamp * 1000;
            return [
              {
                key: data.txid,
                at,
                payload: {
                  txid: data.txid,
                  result: data.result,
                  occurredAt: new Date(at).toISOString(),
                  reason: data.reason ?? undefined,
                  factor: data.factor ?? undefined,
                  username: data.user?.name ?? undefined,
                  userKey: data.user?.key ?? undefined,
                  email: data.email ?? undefined,
                  applicationName: data.application?.name ?? undefined,
                  applicationKey: data.application?.key ?? undefined,
                  accessDeviceIp: data.access_device?.ip ?? undefined
                }
              }
            ];
          });
          const more: unknown = response.metadata?.next_offset;
          const following = Array.isArray(more) ? more.join(',') : more;
          const next =
            typeof following === 'string' && following
              ? `${result}|${following}`
              : result === 'denied'
                ? 'fraud|'
                : undefined;
          return { rows, next };
        }
      });
    }
  })
  .build();

function authenticationTrigger(result: 'denied' | 'fraud', name: string, description: string) {
  return SlateTrigger.create(spec, { key: `authentication_${result}`, name, description })
    .triggerGroup(authenticationEvents)
    .input(eventSchema)
    .output(eventSchema)
    .eventAttributes(['result', 'username', 'applicationKey', 'reason'])
    .matches(value => eventSchema.safeParse(value).data?.result === result)
    .map(async ({ input }) => ({
      type: `authentication.${result}`,
      id: input.txid,
      output: input
    }))
    .build();
}

export const authenticationDenied = authenticationTrigger(
  'denied',
  'Authentication Denied',
  'A Duo authentication attempt was denied.'
);
export const authenticationFraud = authenticationTrigger(
  'fraud',
  'Authentication Marked as Fraud',
  'A Duo authentication attempt was reported as fraudulent.'
);
