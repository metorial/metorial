import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { TavePublicClient } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const overlap = 10 * minute;
const maxPages = 20;
const resources = ['job', 'contact', 'payment'] as const;
const paths = { job: '/job', contact: '/address-book', payment: '/payment' } as const;

const rowSchema = z.looseObject({ id: z.string().min(1), created: z.string().min(1) });
const eventSchema = z.object({ kind: z.enum(resources), record: rowSchema });
const windowSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});
const stateSchema = z.object({
  job: windowSchema,
  contact: windowSchema,
  payment: windowSchema
});

const text = (value: unknown) => (typeof value === 'string' ? value : null);

const readWindow = async (
  client: TavePublicClient,
  kind: (typeof resources)[number],
  warn: (message: string) => void,
  previous: z.infer<typeof windowSchema> | undefined,
  now: number
) => {
  let from = (previous?.through ?? now) - overlap;
  let seen = new Map(previous?.seen);
  let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];

  for (let page = 1; ; page++) {
    let response = await client.listNewest(paths[kind], page);
    let reachedOld = false;
    for (let item of response.items) {
      let row = rowSchema.safeParse(item);
      let at = row.success ? Date.parse(row.data.created) : Number.NaN;
      if (!row.success || Number.isNaN(at)) {
        warn(`tave_${kind}_skipped`);
        continue;
      }
      let record = row.data;
      if (at < from) {
        reachedOld = true;
        continue;
      }
      if (seen.has(record.id)) continue;
      seen.set(record.id, at);
      if (previous) {
        events.push({ payload: { kind, record }, idempotencyKey: `${kind}:${record.id}` });
      }
    }
    if (reachedOld || page >= response.meta.totalPages) break;
    if (page >= maxPages) {
      // Newest first: the first poll has its baseline, later polls leave out the oldest.
      if (previous) warn(`tave_${kind}_truncated`);
      break;
    }
  }

  return {
    events: events.reverse(),
    window: { through: now, seen: [...seen].filter(([, at]) => at >= now - overlap) }
  };
};

export let recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Studio Record Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? undefined
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Tave checkpoint is invalid.'
            );
      let client = new TavePublicClient(ctx.auth);
      let now = Date.now();
      let job = await readWindow(client, 'job', ctx.warn, state?.job, now);
      let contact = await readWindow(client, 'contact', ctx.warn, state?.contact, now);
      let payment = await readWindow(client, 'payment', ctx.warn, state?.payment, now);
      return {
        events: [...contact.events, ...job.events, ...payment.events],
        updatedState: {
          job: job.window,
          contact: contact.window,
          payment: payment.window
        }
      };
    }
  })
  .build();

export let jobCreated = SlateTrigger.create(spec, { key: 'job_created', name: 'Job Created' })
  .triggerGroup(recordEvents)
  .input(eventSchema)
  .output(
    z.object({
      jobId: z.string(),
      name: z.string().nullable(),
      stage: z.string().nullable(),
      jobTypeName: z.string().nullable(),
      leadSourceName: z.string().nullable(),
      eventDate: z.string().nullable(),
      createdAt: z.string()
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'job')
  .map(async ({ input: { record } }) => ({
    type: 'job.created',
    id: record.id,
    output: {
      jobId: record.id,
      name: text(record.name) ?? text(record.title),
      stage: text(record.stage),
      jobTypeName: text(record.jobTypeName),
      leadSourceName: text(record.leadSourceName),
      eventDate: text(record.eventDate),
      createdAt: record.created
    }
  }))
  .build();

export let contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created'
})
  .triggerGroup(recordEvents)
  .input(eventSchema)
  .output(
    z.object({
      contactId: z.string(),
      kind: z.string().nullable(),
      name: z.string().nullable(),
      firstName: z.string().nullable(),
      lastName: z.string().nullable(),
      email: z.string().nullable(),
      createdAt: z.string()
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'contact')
  .map(async ({ input: { record } }) => ({
    type: 'contact.created',
    id: record.id,
    output: {
      contactId: record.id,
      kind: text(record.kind),
      name: text(record.name),
      firstName: text(record.firstName),
      lastName: text(record.lastName),
      email: text(record.email),
      createdAt: record.created
    }
  }))
  .build();

export let paymentCreated = SlateTrigger.create(spec, {
  key: 'payment_created',
  name: 'Payment Created'
})
  .triggerGroup(recordEvents)
  .input(eventSchema)
  .output(
    z.object({
      paymentId: z.string(),
      jobId: z.string().nullable(),
      amount: z.unknown().describe('Payment amount as returned by Tave'),
      status: z.string().nullable(),
      createdAt: z.string()
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'payment')
  .map(async ({ input: { record } }) => ({
    type: 'payment.created',
    id: record.id,
    output: {
      paymentId: record.id,
      jobId: text(record.jobId),
      amount: record.amount ?? null,
      status: text(record.status),
      createdAt: record.created
    }
  }))
  .build();
