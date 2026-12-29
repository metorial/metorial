import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
const overlap = 10 * minute;
const maxPages = 20;

const rowSchema = z.looseObject({
  uid: z.string().min(1),
  created: z.string().min(1),
  role: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  name: z.string().nullish(),
  email: z.string().nullish()
});
const pageSchema = z.looseObject({
  data: z.array(z.unknown()),
  meta: z
    .looseObject({
      pagination: z.looseObject({ totalPages: z.number().nullish() }).nullish()
    })
    .nullish()
});
const eventSchema = z.object({
  kind: z.enum(['contact', 'company']),
  record: rowSchema
});
const windowSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});
const stateSchema = z.object({ contact: windowSchema, company: windowSchema });

const apiDate = (at: number) => new Date(at).toISOString().replace(/\.\d{3}Z$/, '+00:00');

const readWindow = async (
  client: Client,
  kind: 'contact' | 'company',
  warn: (message: string) => void,
  previous: z.infer<typeof windowSchema> | undefined,
  now: number
) => {
  let from = (previous?.through ?? now) - overlap;
  let seen = new Map(previous?.seen);
  let events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
  let through = now;
  let last = from;

  for (let page = 1; ; page++) {
    let response = parseWithServiceError(
      pageSchema,
      await client.listCreatedSince(kind, apiDate(from), page),
      `SuiteDash returned an invalid ${kind} list.`
    );
    for (let item of response.data) {
      let row = rowSchema.safeParse(item);
      let at = row.success ? Date.parse(row.data.created) : Number.NaN;
      if (!row.success || Number.isNaN(at)) {
        warn(`suitedash_${kind}_skipped`);
        continue;
      }
      let record = row.data;
      last = Math.max(last, at);
      if (seen.has(record.uid)) continue;
      seen.set(record.uid, at);
      if (previous) {
        events.push({
          payload: { kind, record },
          idempotencyKey: `${kind}:${record.uid}`
        });
      }
    }
    if (page >= (response.meta?.pagination?.totalPages ?? 1)) break;
    if (page >= maxPages) {
      // Records are oldest first, so the next poll resumes from the last one read.
      through = last + overlap - 1_000;
      break;
    }
  }

  return {
    events,
    window: {
      through,
      seen: [...seen].filter(([, at]) => at >= through - overlap)
    }
  };
};

export let recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'CRM Record Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.publicId) }])
  .polling({
    // Plans allow 400 to 20,000 API calls a month and each poll makes at least two:
    // https://help.suitedash.com/article/550-secure-api
    intervalSeconds: 3600,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? undefined
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved SuiteDash checkpoint is invalid.'
            );
      let client = new Client(ctx.auth);
      let now = Date.now();
      let contact = await readWindow(client, 'contact', ctx.warn, state?.contact, now);
      let company = await readWindow(client, 'company', ctx.warn, state?.company, now);
      return {
        events: [...contact.events, ...company.events],
        updatedState: { contact: contact.window, company: company.window }
      };
    }
  })
  .build();

export let contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created'
})
  .triggerGroup(recordEvents)
  .input(eventSchema)
  .output(
    z.object({
      contactUid: z.string(),
      role: z.string().nullable(),
      firstName: z.string().nullable(),
      lastName: z.string().nullable(),
      email: z.string().nullable(),
      createdAt: z.string()
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'contact')
  .map(async ({ input: { record } }) => ({
    type: 'contact.created',
    id: record.uid,
    output: {
      contactUid: record.uid,
      role: record.role ?? null,
      firstName: record.first_name ?? null,
      lastName: record.last_name ?? null,
      email: record.email ?? null,
      createdAt: record.created
    }
  }))
  .build();

export let companyCreated = SlateTrigger.create(spec, {
  key: 'company_created',
  name: 'Company Created'
})
  .triggerGroup(recordEvents)
  .input(eventSchema)
  .output(
    z.object({
      companyUid: z.string(),
      role: z.string().nullable(),
      name: z.string().nullable(),
      createdAt: z.string()
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'company')
  .map(async ({ input: { record } }) => ({
    type: 'company.created',
    id: record.uid,
    output: {
      companyUid: record.uid,
      role: record.role ?? null,
      name: record.name ?? null,
      createdAt: record.created
    }
  }))
  .build();
