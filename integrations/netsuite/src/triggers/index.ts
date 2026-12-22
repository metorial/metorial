import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { connection } from '../lib/client';
import { requireValue } from '../lib/contracts';
import { spec } from '../spec';

const pageSize = 100;
const pageLimit = 8;
const overlap = 120_000;
// SuiteQL datetimes carry no UTC offset, so the newest row is the only safe clock.
const timestampSchema = z.iso.datetime({ local: true });
const cutoff = z.number().int().min(0).max(253402300799000).multipleOf(1000);
const idSchema = z.string().regex(/^(?:0|-?[1-9]\d{0,29})$/);
const stateSchema = z
  .object({
    accountId: z.string().min(1).max(63),
    start: cutoff,
    through: cutoff,
    pending: z.object({ since: cutoff, through: cutoff, after: idSchema }).optional()
  })
  .refine(
    ({ start, through, pending }) =>
      through >= start &&
      (!pending ||
        (pending.since === Math.max(start, through - overlap) && pending.through > through))
  );
const rowSchema = z.object({
  id: z.union([idSchema, z.number().int()]).transform(String).pipe(idSchema),
  modifiedat: timestampSchema,
  tranid: z.string().nullish(),
  type: z.string().min(1)
});
const eventSchema = z.object({
  accountId: stateSchema.shape.accountId,
  transactionId: idSchema,
  transactionNumber: z.string().nullish(),
  transactionType: rowSchema.shape.type,
  lastModifiedAt: timestampSchema
});

const iso = (value: number) => new Date(value).toISOString();
const millis = (value: string) => Date.parse(value.endsWith('Z') ? value : `${value}Z`);
const latestSchema = z.object({ latest: timestampSchema.nullish() });
const sqlDate = (value: number) =>
  `TO_DATE('${iso(value).slice(0, 19).replace('T', ' ')}', 'YYYY-MM-DD HH24:MI:SS')`;
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.transactionId}:${event.lastModifiedAt}`;

export const transactionChanges = triggerGroup(spec, {
  key: 'transaction_changes',
  name: 'Transaction Changes',
  description: 'Watch transactions the connected NetSuite role can read in SuiteAnalytics.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = connection(ctx.auth, ctx.config);
      const accountId = client.accountId;
      // Exclusive upper bound: one second past the newest visible modification.
      const readThrough = async () => {
        const result = await client.executeSuiteQL(
          `SELECT TO_CHAR(MAX(lastmodifieddate), 'YYYY-MM-DD"T"HH24:MI:SS') AS latest
           FROM transaction`,
          { limit: 1, offset: 0 }
        );
        const newest = latestSchema.safeParse(result.items[0]);
        requireValue(newest.success, 'NetSuite did not return the newest transaction time.');
        return newest.data.latest ? millis(newest.data.latest) + 1000 : 0;
      };
      if (ctx.input.state === null) {
        const now = await readThrough();
        return { events: [], updatedState: { accountId, start: now, through: now } };
      }
      const saved = stateSchema.safeParse(ctx.input.state);
      requireValue(
        saved.success && saved.data.accountId === accountId,
        'NetSuite transaction checkpoint does not match the connected account.'
      );
      const { start, through: committed, pending } = saved.data;
      const since = pending?.since ?? Math.max(start, committed - overlap);
      const through = pending?.through ?? (await readThrough());
      if (through <= committed) return { events: [] };
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let after = pending?.after;
      for (let page = 0; page < pageLimit; page++) {
        const result = await client.executeSuiteQL(
          `SELECT id, type, tranid, TO_CHAR(lastmodifieddate, 'YYYY-MM-DD"T"HH24:MI:SS') AS modifiedat
           FROM transaction
           WHERE lastmodifieddate >= ${sqlDate(since)} AND lastmodifieddate < ${sqlDate(through)}
           ${after === undefined ? '' : `AND id > ${after}`}
           ORDER BY id`,
          { limit: pageSize, offset: 0 }
        );
        requireValue(
          result.items.length <= pageSize && (!result.hasMore || result.items.length > 0),
          'NetSuite returned an invalid transaction page.'
        );
        for (const raw of result.items) {
          const row = rowSchema.safeParse(raw);
          requireValue(row.success, 'NetSuite returned invalid transaction change data.');
          const { id, modifiedat, tranid, type } = row.data;
          const at = millis(modifiedat);
          requireValue(
            (after === undefined || BigInt(id) > BigInt(after)) && at >= since && at < through,
            'NetSuite returned an unordered transaction or an out-of-window timestamp.'
          );
          after = id;
          const payload = {
            accountId,
            transactionId: id,
            transactionNumber: tranid,
            transactionType: type,
            lastModifiedAt: modifiedat
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        if (!result.hasMore)
          return {
            events,
            updatedState: { accountId, start, through }
          };
      }
      requireValue(after !== undefined, 'NetSuite did not advance the transaction cursor.');
      return {
        events,
        updatedState: {
          accountId,
          start,
          through: committed,
          pending: { since, through, after }
        }
      };
    }
  })
  .routingMatchers(async ctx => [{ accountId: connection(ctx.auth, ctx.config).accountId }])
  .build();

export const transactionChanged = SlateTrigger.create(spec, {
  key: 'transaction_changed',
  name: 'Transaction Changed',
  description: 'Receive the latest visible version of a new or updated NetSuite transaction.'
})
  .triggerGroup(transactionChanges)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['accountId', 'transactionId', 'transactionType'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'transaction.changed',
    id: eventId(input),
    output: input
  }))
  .build();
