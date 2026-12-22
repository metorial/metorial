import {
  buildApiServiceError,
  createApiServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const delay = 2 * 60_000;
const overlap = 30 * 60_000;
const hour = 60 * 60_000;
const pageLimit = 10;
const seenLimit = 3000;
const splitLimit = Math.ceil(Math.log2(hour + overlap)); // API date bounds have millisecond precision.
const nativeId = z
  .union([z.int().positive(), z.string().regex(/^[1-9]\d{0,19}$/)])
  .transform(String);
const millis = z.int().nonnegative();
const state = z
  .object({
    extensionId: z.string().min(1),
    origin: z.string(),
    startedAt: millis,
    through: millis,
    seen: z.array(z.tuple([z.string().min(1), millis])).max(seenLimit),
    pending: z.object({ from: millis, to: millis }).optional()
  })
  .refine(
    ({ startedAt, through, pending }) =>
      startedAt <= through &&
      (!pending ||
        (pending.from >= Math.max(startedAt, through - overlap) &&
          pending.from <= through &&
          pending.to > through &&
          pending.to <= through + hour))
  );
const address = z.object({ phoneNumber: z.string().optional(), name: z.string().optional() });
const sms = z.object({
  id: nativeId,
  type: z.literal('SMS'),
  direction: z.literal('Inbound'),
  creationTime: z.iso.datetime({ offset: true }),
  from: address.nullish(),
  to: z.array(address).nullish(),
  subject: z.string().nullish()
});
const pageSchema = z.object({
  records: z.array(sms).max(100),
  // RingCentral may omit page numbers and totals, notably for empty results.
  paging: z.object({
    page: z.int().positive().optional(),
    totalPages: z.int().nonnegative().optional()
  })
});
const output = z.object({
  extensionId: z.string().min(1),
  messageId: z.string().min(1),
  createdAt: z.iso.datetime(),
  from: address.nullable(),
  to: z.array(address),
  text: z.string().nullable()
});
const eventSchema = output.extend({ event: z.literal('sms.received') });
type Event = z.infer<typeof eventSchema>;
const eventId = (e: Event) => `sms.received:${e.extensionId}:${e.messageId}`;
const fail = (message: string) =>
  createApiServiceError(message, { reason: 'ringcentral_sms_poll' });
const safeOrigin = (value: string) => {
  const origin = value.replace(/\/$/, '');
  if (
    !['https://platform.ringcentral.com', 'https://platform.devtest.ringcentral.com'].includes(
      origin
    )
  )
    throw fail('Use a RingCentral production or sandbox API URL to watch SMS messages.');
  return origin;
};

async function read<T>(operation: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw buildApiServiceError(error, {
      providerLabel: 'RingCentral',
      reason: 'ringcentral_sms_poll',
      operation,
      extractMessage: () =>
        'Verify that this connection has access to the extension and ReadMessages permission.'
    });
  }
}

async function extensionId(client: Client) {
  const extension = z
    .object({ id: nativeId })
    .safeParse(await read('read current extension', () => client.getExtensionInfo()));
  if (!extension.success) throw fail('RingCentral did not return a valid extension ID.');
  return extension.data.id;
}

async function readSlice(client: Client, start: number, end: number) {
  const rows = new Map<string, { sms: z.output<typeof sms>; time: number }>();
  const dateFrom = new Date(start).toISOString();
  const dateTo = new Date(end).toISOString();
  let totalPages: number | undefined;
  for (let page = 1; page <= pageLimit; page++) {
    const result = pageSchema.safeParse(
      await read('list inbound SMS', () =>
        client.getMessageList({
          messageType: 'SMS',
          direction: 'Inbound',
          page,
          perPage: 100,
          dateFrom,
          dateTo
        })
      )
    );
    if (!result.success)
      throw fail('RingCentral returned inconsistent SMS mailbox pagination.');
    const { paging, records } = result.data;
    if (
      (paging.page !== undefined && paging.page !== page) ||
      (totalPages !== undefined &&
        paging.totalPages !== undefined &&
        paging.totalPages !== totalPages) ||
      (paging.totalPages === 0 && records.length > 0) ||
      (page > 1 && paging.totalPages !== undefined && paging.totalPages < page)
    )
      throw fail('RingCentral returned inconsistent SMS mailbox pagination.');
    totalPages = paging.totalPages ?? totalPages;
    if (totalPages !== undefined && totalPages > pageLimit) return null;
    for (const sms of result.data.records) {
      if (rows.has(sms.id))
        throw fail('RingCentral repeated an SMS within the paginated window.');
      rows.set(sms.id, { sms, time: Date.parse(sms.creationTime) });
    }
    if (totalPages === undefined ? records.length < 100 : page >= totalPages) {
      // Disjoint local bounds ensure a split-point record belongs to the following slice.
      return [...rows.values()].filter(({ time }) => time >= start && time < end);
    }
  }
  if (totalPages === undefined) return null;
  throw fail('RingCentral SMS window did not finish paging.');
}

export const smsEvents = triggerGroup(spec, {
  key: 'sms_events',
  name: 'RingCentral SMS Events',
  description: 'Watch inbound SMS messages in the connected extension mailbox.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const origin = safeOrigin(ctx.config.baseUrl);
      const client = new Client({ token: ctx.auth.token, baseUrl: origin });
      const now = Date.now();
      const owner = await extensionId(client);
      if (ctx.input.state == null)
        return {
          events: [],
          updatedState: { extensionId: owner, origin, startedAt: now, through: now, seen: [] }
        };
      const saved = state.safeParse(ctx.input.state);
      if (!saved.success || saved.data.extensionId !== owner || saved.data.origin !== origin)
        throw fail(
          'The RingCentral SMS checkpoint does not match this extension or API environment.'
        );
      const { startedAt, through, pending } = saved.data;
      const settled = now - delay;
      const { from: start, to: target } = pending ?? {
        from: Math.max(startedAt, through - overlap),
        to: Math.min(settled, through + hour)
      };
      if (target <= through || target > settled) return { events: [] };

      let end = target;
      for (let splits = 0; splits <= splitLimit; splits++) {
        const rows = await readSlice(client, start, end);
        if (rows === null) {
          if (end - start <= 1)
            throw fail('RingCentral SMS exceeds 10 pages at millisecond precision.');
          end = start + Math.floor((end - start) / 2);
          continue;
        }
        const seen = new Map(saved.data.seen);
        const events: { payload: Event; idempotencyKey: string }[] = [];
        for (const { sms, time } of rows) {
          if (!seen.has(sms.id)) {
            const payload = {
              event: 'sms.received' as const,
              extensionId: owner,
              messageId: sms.id,
              createdAt: new Date(time).toISOString(),
              from: sms.from ?? null,
              to: sms.to ?? [],
              text: sms.subject ?? null
            };
            events.push({ payload, idempotencyKey: eventId(payload) });
          }
          seen.set(sms.id, time);
        }
        const completedThrough = Math.max(through, end);
        const recent = [...seen].filter(([, time]) => time >= completedThrough - overlap);
        if (recent.length > seenLimit)
          ctx.warn({
            reason: 'ringcentral_sms_overlap_dedup_limit',
            message: 'Dense SMS history exceeded the retained overlap deduplication entries.'
          });
        return {
          events: events.sort((a, b) =>
            a.payload.createdAt.localeCompare(b.payload.createdAt)
          ),
          updatedState: {
            extensionId: owner,
            origin,
            startedAt,
            through: completedThrough,
            seen: recent.sort((a, b) => b[1] - a[1]).slice(0, seenLimit),
            // A slice contained within the replay overlap can advance pending without moving through.
            ...(end < target && { pending: { from: end, to: target } })
          }
        };
      }
      throw fail('RingCentral SMS exceeded the time-slice retry limit.');
    }
  })
  .routingMatchers(async ctx => {
    const origin = safeOrigin(ctx.config.baseUrl);
    return [
      {
        origin,
        extensionId: await extensionId(new Client({ token: ctx.auth.token, baseUrl: origin }))
      }
    ];
  })
  .build();

export const smsReceived = SlateTrigger.create(spec, {
  key: 'sms_received',
  name: 'SMS Received'
})
  .triggerGroup(smsEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['extensionId', 'messageId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { event, ...output } }) => ({
    type: event,
    id: eventId({ event, ...output }),
    output
  }))
  .build();
