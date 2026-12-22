import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 500;
const maxPages = 10;
const stateSchema = z.object({
  lastId: z.number().int().nonnegative(),
  resume: z.object({ offset: z.number(), top: z.number() }).optional()
});
const text = z.string().nullable().catch(null);
const scanSchema = z.object({
  scanId: z.string(),
  value: text,
  status: text,
  response: text,
  scannedAt: text,
  serviceId: text,
  serviceName: text,
  userId: text,
  userName: text,
  deviceId: text,
  deviceName: text,
  answers: z.array(z.object({ questionId: text, answerText: text }))
});

export const scanEvents = triggerGroup(spec, {
  key: 'scan_events',
  name: 'Scan Events',
  eventSchema: scanSchema
})
  .routingMatchers(async ({ auth }) => [{ credential: seenEntryKey(auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved CodeREADr checkpoint is invalid.'
            );
      const client = new Client(ctx.auth.token);
      const list = async (limit: number, offset: number) =>
        (
          await client.retrieveScans({
            orderBy: 'scan_id_desc',
            limit: String(limit),
            offset: String(offset),
            timezone: 'UTC'
          })
        ).scans;

      if (!state) {
        const newest = Number((await list(1, 0))[0]?.scanId ?? 0);
        return { events: [], updatedState: { lastId: newest } };
      }

      const events = new Map<string, z.infer<typeof scanSchema>>();
      const result = (updatedState: z.infer<typeof stateSchema>) => ({
        events: [...events.values()].map(payload => ({
          idempotencyKey: `scan:${payload.scanId}`,
          payload
        })),
        updatedState
      });
      let offset = state.resume?.offset ?? 0;
      let top = state.resume?.top ?? state.lastId;
      for (let page = 0; page < maxPages; page++) {
        const scans = await list(pageSize, offset);
        let reachedKnown = false;
        for (const scan of scans) {
          const scanId = Number(scan.scanId);
          if (scanId <= state.lastId) {
            reachedKnown = true;
            continue;
          }
          top = Math.max(top, scanId);
          events.set(
            scan.scanId,
            parseWithServiceError(
              scanSchema,
              {
                scanId: scan.scanId,
                value: scan.tid ?? null,
                status: scan.status ?? null,
                response: scan.result ?? null,
                scannedAt: scan.timestamp ?? null,
                serviceId: scan.serviceId ?? null,
                serviceName: scan.service ?? null,
                userId: scan.userId ?? null,
                userName: scan.user ?? null,
                deviceId: scan.deviceId ?? null,
                deviceName: scan.device ?? null,
                answers: scan.answers ?? []
              },
              'CodeREADr returned an invalid scan.'
            )
          );
        }
        if (reachedKnown || scans.length < pageSize) return result({ lastId: top });
        offset += scans.length;
      }
      return result({ lastId: state.lastId, resume: { offset, top } });
    }
  })
  .build();

export const scanReceived = SlateTrigger.create(spec, {
  key: 'scan_received',
  name: 'Scan Received',
  description: 'A new barcode scan was recorded in the account, including invalid scans.'
})
  .triggerGroup(scanEvents)
  .input(scanSchema)
  .output(scanSchema)
  .eventAttributes(['serviceId', 'status'])
  .matches(payload => scanSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'scan.received', id: input.scanId, output: input }))
  .build();
