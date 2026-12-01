import { SlateTool } from '@slates/provider';
import { z } from 'zod';
import { Client } from '../lib/client';
import { apolloServiceError } from '../lib/errors';
import { spec } from '../spec';

let recordSchema = z.record(z.string(), z.any());

let metricSchema = z
  .object({
    value: z.string().describe('Apollo metric identifier, such as num_emails_sent'),
    smart_datetime_reference: z
      .string()
      .describe('Date field for this metric from the Apollo metrics reference'),
    smart_user_id_reference: z
      .string()
      .describe('User field for this metric from the Apollo metrics reference')
  })
  .passthrough();

let dimensionSchema = z
  .object({
    name: z.string().describe('Apollo grouping dimension, such as smart_user_id')
  })
  .passthrough();

let dateRangeSchema = z
  .object({
    modality: z.string().describe('Apollo date range preset, such as last_30_days')
  })
  .passthrough();

export let queryAnalyticsReport = SlateTool.create(spec, {
  name: 'Query Analytics Report',
  key: 'query_analytics_report',
  description:
    "Query Apollo's analytics report engine for aggregated sales activity metrics, grouped rows, or pivot reports.",
  instructions: [
    'Use metrics, groupBy, filters, and dateRanges values from Apollo Analytics or the Apollo metrics and dimensions reference.',
    'groupBy and pivotGroupBy each support at most one entry.'
  ],
  constraints: ['Requires an API key with access to api/v1/reports/sync_report'],
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      metrics: z.array(metricSchema).describe('Metric definitions to query'),
      groupBy: z
        .array(dimensionSchema)
        .describe('Row grouping dimensions. Use an empty array for flat totals.'),
      pivotGroupBy: z
        .array(dimensionSchema)
        .optional()
        .describe('Optional pivot column grouping dimension. Maximum one entry.'),
      sorts: z
        .array(recordSchema)
        .describe(
          'Use a metric definition under metric and a boolean asc for the sort direction. Use an empty array for default ordering.'
        ),
      filters: recordSchema.describe(
        'Filter map. Use an empty object for no filters. For custom_range, include smart_datetime_range with min and max dates in YYYY-MM-DD format.'
      ),
      groupByTotalsSelected: z
        .boolean()
        .describe('Whether to include an aggregated totals row'),
      pivotGroupByTotalsSelected: z
        .boolean()
        .describe('Whether to include an aggregated pivot totals column'),
      dateRanges: z
        .array(dateRangeSchema)
        .describe('Date range definitions. Maximum one entry.'),
      skipGroupByValues: z
        .array(z.string())
        .optional()
        .describe('Dimension values to exclude from the result rows'),
      minRatioDenominator: z
        .number()
        .optional()
        .describe('Minimum denominator for ratio metrics')
    })
  )
  .output(
    z.object({
      report: recordSchema
    })
  )
  .handleInvocation(async ctx => {
    if (ctx.input.groupBy.length > 1) {
      throw apolloServiceError('groupBy supports at most one entry.');
    }
    if ((ctx.input.pivotGroupBy?.length ?? 0) > 1) {
      throw apolloServiceError('pivotGroupBy supports at most one entry.');
    }
    if (ctx.input.dateRanges.length > 1) {
      throw apolloServiceError('dateRanges supports at most one entry.');
    }
    if ((ctx.input.skipGroupByValues?.length ?? 0) > 500) {
      throw apolloServiceError('skipGroupByValues supports up to 500 entries.');
    }

    let client = new Client({ token: ctx.auth.token, authType: ctx.auth.authType });
    let report = await client.queryAnalyticsReport({
      metrics: ctx.input.metrics,
      group_by: ctx.input.groupBy,
      pivot_group_by: ctx.input.pivotGroupBy || [],
      sorts: ctx.input.sorts,
      filters: ctx.input.filters,
      group_by_totals_selected: ctx.input.groupByTotalsSelected,
      pivot_group_by_totals_selected: ctx.input.pivotGroupByTotalsSelected,
      date_ranges: ctx.input.dateRanges,
      skip_group_by_values: ctx.input.skipGroupByValues,
      min_ratio_denominator: ctx.input.minRatioDenominator
    });

    return {
      output: { report },
      message: 'Retrieved Apollo analytics report.'
    };
  })
  .build();
