import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
// CommCare indexes submissions shortly after receiving them.
const overlap = 30 * minute;
const pageSize = 100;
const maxPages = 20;

const formSchema = z.looseObject({
  id: z.string().min(1),
  received_on: z.string().min(1),
  app_id: z.string().nullish(),
  form: z.record(z.string(), z.unknown()).nullish()
});
const caseSchema = z.looseObject({
  case_id: z.string().min(1),
  indexed_on: z.string().nullish(),
  server_date_modified: z.string().nullish(),
  date_modified: z.string().nullish(),
  closed: z.boolean().nullish(),
  properties: z.record(z.string(), z.unknown()).nullish()
});
const eventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('form'), record: formSchema }),
  z.object({ kind: z.literal('case'), record: caseSchema })
]);
type Event = z.infer<typeof eventSchema>;

const windowSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});
const stateSchema = z.object({ form: windowSchema, case: windowSchema });
const pageSchema = z.looseObject({
  meta: z.looseObject({ next: z.string().nullish() }),
  objects: z.array(z.unknown())
});

const parseTime = (value: string) =>
  Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`);
const apiDate = (at: number) => new Date(at).toISOString().slice(0, 19);

const toEvent = (kind: 'form' | 'case', item: unknown) => {
  if (kind === 'form') {
    let record = formSchema.safeParse(item).data;
    if (!record) return null;
    return {
      key: record.id,
      at: parseTime(record.received_on),
      payload: { kind, record } satisfies Event
    };
  }
  let record = caseSchema.safeParse(item).data;
  if (!record) return null;
  let modified = record.server_date_modified || record.date_modified || '';
  return {
    key: `${record.case_id}:${modified}`,
    at: parseTime(record.indexed_on || modified),
    payload: { kind, record } satisfies Event
  };
};

const readWindow = async (
  client: Client,
  kind: 'form' | 'case',
  previous: z.infer<typeof windowSchema> | undefined,
  now: number,
  warn: (message: string) => void
) => {
  let from = (previous?.through ?? now) - overlap;
  let seen = new Map(previous?.seen);
  let events: { payload: Event; idempotencyKey: string }[] = [];
  let through = now;
  let last = from;

  for (let page = 0; ; page++) {
    let params = { start: apiDate(from), limit: pageSize, offset: page * pageSize };
    let response = parseWithServiceError(
      pageSchema,
      kind === 'form'
        ? await client.listReceivedForms(params)
        : await client.listIndexedCases(params),
      `CommCare returned an invalid ${kind} list.`
    );
    for (let item of response.objects) {
      let event = toEvent(kind, item);
      if (!event) {
        warn(`commcare_${kind}_skipped`);
        continue;
      }
      let { key, at, payload } = event;
      if (!Number.isNaN(at)) last = Math.max(last, at);
      if (seen.has(key)) continue;
      seen.set(key, Number.isNaN(at) ? now : at);
      if (previous) events.push({ payload, idempotencyKey: `${kind}:${key}` });
    }
    if (!response.meta.next) break;
    if (page + 1 >= maxPages) {
      // Results are oldest first, so the next poll resumes from the last one read.
      through = last + overlap - 1_000;
      break;
    }
  }

  return {
    events,
    window: { through, seen: [...seen].filter(([, at]) => at >= through - overlap) }
  };
};

export let dataEvents = triggerGroup(spec, {
  key: 'data_events',
  name: 'Project Data Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.config.domain) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? undefined
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved CommCare checkpoint is invalid.'
            );
      let client = new Client({
        domain: ctx.config.domain,
        username: ctx.auth.username,
        token: ctx.auth.token
      });
      let now = Date.now();
      let warn = (message: string) => ctx.warn(message);
      let forms = await readWindow(client, 'form', state?.form, now, warn);
      let cases = await readWindow(client, 'case', state?.case, now, warn);
      return {
        events: [...forms.events, ...cases.events],
        updatedState: { form: forms.window, case: cases.window }
      };
    }
  })
  .build();

export let formSubmitted = SlateTrigger.create(spec, {
  key: 'form_submitted',
  name: 'Form Submitted'
})
  .triggerGroup(dataEvents)
  .input(eventSchema)
  .output(
    z.object({
      formId: z.string(),
      formName: z.string().nullable(),
      appId: z.string().nullable(),
      receivedOn: z.string(),
      form: z.record(z.string(), z.unknown()).describe('Submitted form data')
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'form')
  .map(async ({ input }) => {
    let record = formSchema.parse(input.record);
    let name = record.form?.['@name'];
    return {
      type: 'form.submitted',
      id: record.id,
      output: {
        formId: record.id,
        formName: typeof name === 'string' ? name : null,
        appId: record.app_id ?? null,
        receivedOn: record.received_on,
        form: record.form ?? {}
      }
    };
  })
  .build();

export let caseChanged = SlateTrigger.create(spec, {
  key: 'case_changed',
  name: 'Case Created or Updated'
})
  .triggerGroup(dataEvents)
  .input(eventSchema)
  .output(
    z.object({
      caseId: z.string(),
      closed: z.boolean(),
      modifiedAt: z.string().nullable(),
      properties: z.record(z.string(), z.unknown())
    })
  )
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'case')
  .map(async ({ input }) => {
    let record = caseSchema.parse(input.record);
    return {
      type: record.closed ? 'case.closed' : 'case.updated',
      id: `${record.case_id}:${record.server_date_modified ?? record.date_modified}`,
      output: {
        caseId: record.case_id,
        closed: record.closed ?? false,
        modifiedAt: record.server_date_modified ?? record.date_modified ?? null,
        properties: record.properties ?? {}
      }
    };
  })
  .build();
