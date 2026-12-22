import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const rowLimit = 5000;
const seriesLimit = 5000;
const baselineMs = 60 * 60_000;
// Statuses carry the scheduled task time, so tasks with an offset write them late.
const overlapMs = 10 * 60_000;
const retentionMs = 7 * 24 * 60 * 60_000;

const selectionSchema = z.object({
  orgId: z
    .string()
    .regex(/^[0-9a-f]+$/)
    .optional()
    .describe(
      'Organization ID whose checks are watched. Required when the token can access more than one organization.'
    )
});
const eventSchema = z.object({
  checkId: z.string(),
  checkName: z.string().nullable(),
  level: z.string(),
  previousLevel: z.string().nullable(),
  message: z.string(),
  time: z.string(),
  tags: z.record(z.string(), z.string())
});
const stateSchema = z.object({
  orgId: z.string(),
  through: z.number(),
  levels: z.array(z.tuple([z.string(), z.string(), z.number()]))
});

export const parseCsvRows = (csv: string) => {
  const rows: Record<string, string>[] = [];
  let header: string[] | null = null;
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  const endLine = () => {
    fields.push(field);
    const line = fields;
    fields = [];
    field = '';
    if (line.length === 1 && line[0] === '') header = null;
    else if (line[0]?.startsWith('#')) header = null;
    else if (!header) header = line;
    else rows.push(Object.fromEntries(header.map((name, i) => [name, line[i] ?? ''])));
  };
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (csv[i + 1] === '"') field += csv[++i];
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      fields.push(field);
      field = '';
    } else if (char === '\n') endLine();
    else if (char !== '\r') field += char;
  }
  if (field || fields.length) endLine();
  return rows;
};

const reserved = new Set([
  '',
  'result',
  'table',
  '_start',
  '_stop',
  '_time',
  '_value',
  '_field',
  '_measurement',
  '_level'
]);

export const checkStatuses = triggerGroup(spec, {
  key: 'check_statuses',
  name: 'Check Statuses',
  eventSchema,
  selectionSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selection = parseWithServiceError(
        selectionSchema,
        ctx.input.selection ?? {},
        'Select a valid InfluxDB organization ID.'
      );
      let orgId =
        selection.orgId ??
        (typeof ctx.config.orgId === 'string' ? ctx.config.orgId : undefined);
      if (!orgId) {
        const { orgs } = parseWithServiceError(
          z.object({ orgs: z.array(z.looseObject({ id: z.string() })) }),
          await createClient(ctx).listOrganizations(),
          'InfluxDB returned an invalid organization list.'
        );
        if (orgs.length !== 1)
          throw createApiServiceError('Select the organization whose checks are watched.');
        orgId = orgs[0]!.id;
      }
      let saved = parseWithServiceError(
        stateSchema.nullable(),
        ctx.input.state ?? null,
        'The saved InfluxDB checkpoint is invalid.'
      );
      if (saved && saved.orgId !== orgId) saved = null;

      const now = Date.now();
      const start = saved ? saved.through - overlapMs : now - baselineMs;
      const csv = await createClient({
        config: ctx.config,
        auth: ctx.auth,
        input: { orgId }
      }).queryData({
        query: [
          'from(bucket: "_monitoring")',
          `  |> range(start: ${new Date(start).toISOString()}, stop: ${new Date(now).toISOString()})`,
          '  |> filter(fn: (r) => r._measurement == "statuses" and r._field == "_message")',
          '  |> group()',
          '  |> sort(columns: ["_time"])',
          // The first run only needs the latest levels, so it reads newest rows.
          saved ? `  |> limit(n: ${rowLimit})` : `  |> tail(n: ${rowLimit})`
        ].join('\n')
      });
      const rows = parseCsvRows(csv);
      const levels = new Map(saved?.levels.map(([key, level, at]) => [key, { level, at }]));
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let last = start;
      for (const row of rows) {
        const at = Date.parse(row._time ?? '');
        const level = row._level;
        const checkId = row._check_id;
        if (!Number.isFinite(at) || !level || !checkId) continue;
        last = Math.max(last, at);
        const tags = Object.fromEntries(
          Object.entries(row)
            .filter(([name, value]) => !reserved.has(name) && value !== '')
            .sort(([a], [b]) => a.localeCompare(b))
        );
        const series = seenEntryKey(JSON.stringify(tags));
        const previous = levels.get(series);
        if (previous && at <= previous.at) continue;
        levels.set(series, { level, at });
        if (!saved || previous?.level === level || (!previous && level === 'ok')) continue;
        const { _check_id, _check_name, ...otherTags } = tags;
        events.push({
          idempotencyKey: `${series}:${row._time}`,
          payload: {
            checkId,
            checkName: row._check_name || null,
            level,
            previousLevel: previous?.level ?? null,
            message: row._value ?? '',
            time: row._time!,
            tags: otherTags
          }
        });
      }
      const truncated = saved !== null && rows.length >= rowLimit;
      // A burst that fills the limit inside the overlap moves ahead instead of blocking every poll.
      if (truncated && last <= saved!.through) ctx.warn('influxdb_check_statuses_truncated');
      return {
        events,
        updatedState: {
          orgId,
          through: truncated ? Math.max(last, saved!.through + overlapMs) : now,
          levels: [...levels]
            .filter(([, value]) => value.at >= now - retentionMs)
            .sort(([, a], [, b]) => b.at - a.at)
            .slice(0, seriesLimit)
            .map(([key, value]) => [key, value.level, value.at])
        }
      };
    }
  })
  .build();

export const checkStatusChanged = SlateTrigger.create(spec, {
  key: 'check_status_changed',
  name: 'Check Status Changed',
  description: 'A monitoring check moved to a different level, such as ok to crit.'
})
  .triggerGroup(checkStatuses)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['checkId', 'level'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'check.status_changed',
    id: `${input.checkId}:${input.time}`,
    output: input
  }))
  .build();
