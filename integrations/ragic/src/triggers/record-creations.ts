import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createClient, normalizeServerDomain } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  tabFolder: z
    .string()
    .regex(/^[^/?#\\]+(?:\/[^/?#\\]+)*$/)
    .max(512)
    .refine(path => path.split('/').every(part => part !== '.' && part !== '..'))
    .describe('Folder path in the Ragic sheet URL, without leading or trailing slashes.'),
  sheetIndex: z.number().int().nonnegative().describe('Sheet number in the Ragic sheet URL.')
});
// Sheet-local time without an offset. Ragic documents both date separators.
const localTimestamp = z.string().regex(/^\d{4}[/-]\d{2}[/-]\d{2} \d{2}:\d{2}:\d{2}$/);
const recordId = z.number().int().nonnegative();
const recordSchema = z
  .object({
    _ragicId: recordId,
    _create_date: localTimestamp
  })
  .catchall(z.unknown());
const listing = z.record(z.string().regex(/^\d+$/), recordSchema);
const outputSchema = selectionSchema.extend({
  recordId,
  createdAt: localTimestamp,
  record: recordSchema
});
const eventSchema = outputSchema.extend({ id: z.string() });
const second = z.number().int().nonnegative().max(253402300799);
const stateSchema = z.object({
  version: z.literal(1),
  source: z.string(),
  from: second,
  seen: z.array(recordId),
  offset: z.number().int().nonnegative().optional()
});
const pageSize = 100;
const pageStep = 75;
const maxPages = 5;
const formatSeconds = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0, 19).replaceAll('-', '/').replace('T', ' ');
const readSeconds = (date: string) => {
  const local = date.replaceAll('-', '/');
  const parsed = Date.parse(`${local.replaceAll('/', '-').replace(' ', 'T')}Z`) / 1000;
  if (!Number.isFinite(parsed) || formatSeconds(parsed) !== local)
    throw createApiServiceError('Ragic returned an invalid creation date.');
  return parsed;
};
const accountSource = (
  authDomain: string | undefined,
  config: { accountName: string; serverDomain?: unknown }
) => ({
  serverDomain: normalizeServerDomain(authDomain ?? config.serverDomain ?? 'www.ragic.com'),
  accountName: config.accountName
});

export const recordCreations = triggerGroup(spec, {
  key: 'record_creations',
  name: 'Ragic Record Creations',
  description: 'Watch records created in a selected Ragic sheet by their creation time.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const sheet = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Ragic sheet.'
      );
      const source = JSON.stringify([accountSource(ctx.auth.serverDomain, ctx.config), sheet]);
      const client = createClient(ctx.auth, ctx.config);
      // Creation times are in the sheet's time zone, so only compare them with each other.
      const read = async (params: {
        where?: { fieldId: string; operator: string; value: string }[];
        direction: 'ASC' | 'DESC';
        offset?: number;
      }) => {
        const page = parseWithServiceError(
          listing,
          await client.listRecords(sheet, {
            where: params.where,
            order: { fieldId: '105', direction: params.direction },
            limit: pageSize,
            offset: params.offset,
            info: true,
            subtables: false,
            naming: 'EID'
          }),
          'Ragic returned invalid creation metadata.'
        );
        return Object.entries(page)
          .map(([key, record]) => {
            if (String(record._ragicId) !== key)
              throw createApiServiceError('Ragic returned an inconsistent record ID.');
            return { record, created: readSeconds(record._create_date) };
          })
          .sort((a, b) => a.created - b.created || a.record._ragicId - b.record._ragicId);
      };
      const idsAt = (rows: Awaited<ReturnType<typeof read>>, at: number) =>
        rows.filter(row => row.created === at).map(row => row.record._ragicId);
      if (ctx.input.state == null) {
        const rows = await read({ direction: 'DESC' });
        const from = rows.at(-1)?.created ?? 0;
        return {
          events: [],
          updatedState: { version: 1, source, from, seen: idsAt(rows, from) }
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Ragic record checkpoint.'
      );
      if (state.source !== source)
        throw createApiServiceError(
          'The Ragic record checkpoint does not match the selected sheet.'
        );
      let { from } = state;
      let offset = state.offset ?? 0;
      let seen = new Set(state.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
        const rows = await read({
          where: [{ fieldId: '105', operator: 'gte', value: formatSeconds(from) }],
          direction: 'ASC',
          offset
        });
        for (const { record, created } of rows) {
          if (created < from)
            throw createApiServiceError(
              'Ragic returned a record outside the requested creation window.'
            );
          if (created === from && seen.has(record._ragicId)) continue;
          const id = JSON.stringify([source, record._ragicId, record._create_date]);
          events.push({
            idempotencyKey: id,
            payload: {
              ...sheet,
              id,
              recordId: record._ragicId,
              createdAt: record._create_date,
              record
            }
          });
        }
        const last = rows.at(-1)?.created ?? from;
        const full = rows.length >= pageSize;
        if (last > from) {
          from = last;
          seen = new Set(idsAt(rows, last));
          offset = 0;
        } else {
          for (const id of idsAt(rows, from)) seen.add(id);
          // More records share this second than one page holds.
          offset = full ? offset + pageStep : 0;
        }
        if (!full) break;
      }
      return {
        events,
        updatedState: {
          version: 1,
          source,
          from,
          seen: [...seen],
          ...(offset ? { offset } : {})
        }
      };
    }
  })
  .routingMatchers(async ({ auth, config }) => [accountSource(auth.serverDomain, config)])
  .build();

export const recordCreated = SlateTrigger.create(spec, {
  key: 'record_created',
  name: 'Record Created',
  description: 'A new record became visible in the selected Ragic sheet.'
})
  .triggerGroup(recordCreations)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['tabFolder', 'sheetIndex', 'recordId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { id, ...output } }) => ({ id, type: 'record.created', output }))
  .build();
