import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let day = 86_400_000;
let maxPages = 5;
let text = z.string().nullish();
let rowSchema = z.object({
  opp_key: z.string().min(1),
  version_key: text,
  title: text,
  description_text: text,
  ai_summary: text,
  source_type: text,
  source_id: text,
  captured_date: text,
  posted_date: text,
  due_date: text,
  set_aside: text,
  val_est_low: z.union([z.string(), z.number()]).nullish(),
  val_est_high: z.union([z.string(), z.number()]).nullish(),
  pop_state: text,
  path: text,
  agency: z.object({ agency_name: text }).nullish()
});
let outputSchema = z.object({
  opportunityKey: z.string(),
  versionKey: z.string().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  aiSummary: z.string().optional(),
  sourceType: z.string().optional(),
  sourceId: z.string().optional(),
  capturedDate: z.string(),
  postedDate: z.string().optional(),
  dueDate: z.string().optional(),
  agencyName: z.string().optional(),
  setAside: z.string().optional(),
  estimatedValueLow: z.string().optional(),
  estimatedValueHigh: z.string().optional(),
  placeOfPerformanceState: z.string().optional(),
  url: z.string().optional()
});
let selectionSchema = z.object({
  searchId: z
    .string()
    .min(1)
    .describe('HigherGov SearchID of the saved opportunity search to monitor')
});
let stateSchema = z.object({
  searchId: z.string(),
  date: z.iso.date(),
  page: z.number().int().positive()
});

let dateOf = (time: number) => new Date(time).toISOString().slice(0, 10);
let optional = (value: string | number | null | undefined) =>
  value === null || value === undefined || value === '' ? undefined : String(value);

export let opportunityEvents = triggerGroup(spec, {
  key: 'opportunities',
  name: 'Opportunities',
  description: 'Watch for opportunities newly added to HigherGov that match a saved search.',
  selectionSchema,
  eventSchema: outputSchema
})
  .polling({
    intervalSeconds: 3600,
    pollEvents: async ctx => {
      let { searchId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Provide the HigherGov saved search to monitor.'
      );
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved HigherGov checkpoint is invalid.'
            );
      // Each day is read once after it has ended, so records are not re-read against the monthly quota.
      let openDate = dateOf(Date.now() - day / 2);
      if (!state || state.searchId !== searchId) {
        return { events: [], updatedState: { searchId, date: openDate, page: 1 } };
      }
      if (state.date >= openDate) return { events: [], updatedState: state };

      let client = new Client(ctx.auth.token);
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let page = state.page;
      for (let read = 0; read < maxPages; read++) {
        let response = await client.getOpportunities({
          searchId,
          capturedDate: state.date,
          ordering: 'captured_date',
          pageNumber: page,
          pageSize: 100
        });
        for (let result of response.results) {
          let parsed = rowSchema.safeParse(result);
          if (!parsed.success) {
            ctx.warn('Skipped a HigherGov opportunity without a usable key.');
            continue;
          }
          let row = parsed.data;
          if (row.captured_date && row.captured_date !== state.date) continue;
          events.push({
            idempotencyKey: `${row.opp_key}:${row.version_key ?? state.date}`,
            payload: {
              opportunityKey: row.opp_key,
              versionKey: optional(row.version_key),
              title: optional(row.title),
              description: optional(row.description_text),
              aiSummary: optional(row.ai_summary),
              sourceType: optional(row.source_type),
              sourceId: optional(row.source_id),
              capturedDate: state.date,
              postedDate: optional(row.posted_date),
              dueDate: optional(row.due_date),
              agencyName: optional(row.agency?.agency_name),
              setAside: optional(row.set_aside),
              estimatedValueLow: optional(row.val_est_low),
              estimatedValueHigh: optional(row.val_est_high),
              placeOfPerformanceState: optional(row.pop_state),
              url: optional(row.path)
            }
          });
        }
        if (page >= response.meta.pagination.pages) {
          let date = dateOf(Date.parse(`${state.date}T00:00:00Z`) + day);
          return { events, updatedState: { searchId, date, page: 1 } };
        }
        if (!response.results.length) {
          throw createApiServiceError('HigherGov returned an empty opportunity page.');
        }
        page++;
      }
      return { events, updatedState: { searchId, date: state.date, page } };
    }
  })
  .routingMatchers(async () => [{ source: 'highergov_saved_search' }])
  .build();

export let newOpportunity = SlateTrigger.create(spec, {
  key: 'new_opportunity',
  name: 'New Opportunity'
})
  .triggerGroup(opportunityEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['opportunityKey', 'sourceType', 'agencyName'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'opportunity.created',
    id: `${input.opportunityKey}:${input.versionKey ?? input.capturedDate}`,
    output: input
  }))
  .build();
