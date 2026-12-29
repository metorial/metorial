import {
  allOf,
  assertNewPageToken,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { MetaAdsClient } from '../lib/client';
import { metaAdsServiceError } from '../lib/errors';
import { spec } from '../spec';

const MAX_PAGES = 20;
const OVERLAP = 300;
const graphId = z.string().regex(/^[1-9]\d{0,31}$/);
const cursor = z.string().min(1).max(8192);
const time = z.number().int().min(0).max(253402300799);
const selectionSchema = z.object({
  pageId: graphId.optional().describe('Facebook Page that owns the lead form.'),
  formId: graphId.describe('Lead form to watch. Use List Lead Forms to find its ID.')
});
const optional = z.string().optional().catch(undefined);
const leadSchema = z.object({
  id: graphId,
  created_time: z.string(),
  field_data: z
    .array(
      z
        .object({ name: z.string(), values: z.array(z.unknown()).nullish() })
        .nullable()
        .catch(null)
    )
    .nullish()
    .catch(null),
  ad_id: optional,
  ad_name: optional,
  campaign_id: optional,
  campaign_name: optional,
  is_organic: z.boolean().optional().catch(undefined)
});
const outputSchema = z.object({
  leadId: graphId,
  formId: graphId,
  createdAt: z.iso.datetime(),
  fieldData: z.array(z.object({ name: z.string(), values: z.array(z.string()) })),
  adId: z.string().optional(),
  adName: z.string().optional(),
  campaignId: z.string().optional(),
  campaignName: z.string().optional(),
  isOrganic: z.boolean().optional()
});
const pageSchema = z.object({
  data: z.array(z.unknown()),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: cursor.optional() }).optional()
    })
    .optional()
});
const stateSchema = z.object({
  formId: graphId,
  start: time,
  through: time,
  recent: z.array(z.object({ id: graphId, at: time })),
  until: time.optional(),
  from: time.optional()
});

const createClient = (
  ctx: { config: { adAccountId: string; apiVersion: string } },
  token: string
) =>
  new MetaAdsClient({
    token,
    adAccountId: ctx.config.adAccountId,
    apiVersion: ctx.config.apiVersion
  });

export const leadFormSubmissions = triggerGroup(spec, {
  key: 'lead_form_submissions',
  name: 'Lead Form Submissions',
  description: 'Checks a selected lead ad form for new leads.',
  selectionSchema,
  eventSchema: outputSchema
})
  .selectionOptions({
    pageId: {
      list: async ctx => {
        const after = parseWithServiceError(
          cursor.nullable(),
          ctx.input.pageToken,
          'Invalid Page list token.'
        );
        const page = parseWithServiceError(
          pageSchema,
          await createClient(ctx, ctx.auth.token).getPages({
            fields: 'id,name',
            limit: 100,
            after: after ?? undefined
          }),
          'Meta returned an invalid Page list.'
        );
        const query = ctx.input.query?.trim().toLowerCase() ?? '';
        return {
          options: page.data.flatMap(raw => {
            const item = z.object({ id: graphId, name: z.string() }).safeParse(raw);
            return item.success && item.data.name.toLowerCase().includes(query)
              ? [{ value: item.data.id, label: item.data.name }]
              : [];
          }),
          nextPageToken: page.paging?.next ? (page.paging.cursors?.after ?? null) : null
        };
      }
    },
    formId: {
      list: async ctx => {
        const pageId = parseWithServiceError(
          graphId,
          ctx.input.selection.pageId,
          'Select a Facebook Page first.'
        );
        const after = parseWithServiceError(
          cursor.nullable(),
          ctx.input.pageToken,
          'Invalid lead form list token.'
        );
        const { access_token } = parseWithServiceError(
          z.object({ access_token: z.string().min(1) }),
          await createClient(ctx, ctx.auth.token).getPageToken(pageId),
          'Meta did not grant access to manage leads for this Page.'
        );
        const page = parseWithServiceError(
          pageSchema,
          await createClient(ctx, access_token).getLeadForms(pageId, {
            fields: 'id,name',
            limit: 100,
            after: after ?? undefined
          }),
          'Meta returned an invalid lead form list.'
        );
        const query = ctx.input.query?.trim().toLowerCase() ?? '';
        return {
          options: page.data.flatMap(raw => {
            const item = z.object({ id: graphId, name: optional }).safeParse(raw);
            if (!item.success) return [];
            const label = item.data.name ?? item.data.id;
            return label.toLowerCase().includes(query) ? [{ value: item.data.id, label }] : [];
          }),
          nextPageToken: page.paging?.next ? (page.paging.cursors?.after ?? null) : null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { formId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Meta lead form.'
      );
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Meta lead checkpoint is invalid.'
            );
      const now = Math.floor(Date.now() / 1000);
      if (!saved || saved.formId !== formId)
        return { events: [], updatedState: { formId, start: now, through: now, recent: [] } };

      const client = createClient(ctx, ctx.auth.token);
      const until = saved.until ?? now;
      // While catching up, continue from the last slice without repeating the overlap.
      const from = saved.from ?? saved.through - OVERLAP;
      const filtering = [
        { field: 'time_created', operator: 'GREATER_THAN', value: from },
        ...(saved.until
          ? [{ field: 'time_created', operator: 'LESS_THAN', value: until }]
          : [])
      ];
      const seen = new Set(saved.recent.map(entry => entry.id));
      const recent = [...saved.recent];
      const events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      const tokens = new Set<string>();
      let after: string | undefined;
      let complete = false;
      for (let i = 0; i < MAX_PAGES && !complete; i++) {
        const page = parseWithServiceError(
          pageSchema,
          await client.getLeads(formId, { limit: 100, after, filtering }),
          'Meta returned an invalid lead page.'
        );
        for (const raw of page.data) {
          const lead = leadSchema.safeParse(raw);
          const at = lead.success ? Date.parse(lead.data.created_time) : Number.NaN;
          if (!lead.success || !Number.isFinite(at)) {
            ctx.warn('Skipped an unreadable Meta lead.');
            continue;
          }
          const { id } = lead.data;
          if (seen.has(id) || at < saved.start * 1000) continue;
          seen.add(id);
          recent.push({ id, at: Math.floor(at / 1000) });
          events.push({
            idempotencyKey: id,
            payload: {
              leadId: id,
              formId,
              createdAt: new Date(at).toISOString(),
              fieldData: (lead.data.field_data ?? []).flatMap(field =>
                field ? [{ name: field.name, values: (field.values ?? []).map(String) }] : []
              ),
              adId: lead.data.ad_id,
              adName: lead.data.ad_name,
              campaignId: lead.data.campaign_id,
              campaignName: lead.data.campaign_name,
              isOrganic: lead.data.is_organic
            }
          });
        }
        if (!page.paging?.next) {
          complete = true;
        } else {
          after = parseWithServiceError(
            cursor,
            page.paging.cursors?.after,
            'Meta omitted a continuation cursor.'
          );
          assertNewPageToken(tokens, after, () =>
            metaAdsServiceError('Meta repeated a lead cursor.')
          );
        }
      }

      if (!complete) {
        const span = until - from;
        if (span < 4)
          throw metaAdsServiceError('Too many Meta leads in one second to finish paging.');
        return {
          events: [],
          updatedState: { ...saved, from, until: from + Math.floor(span / 2) }
        };
      }
      const through = saved.until ? Math.max(saved.through, until - 1) : now;
      return {
        events,
        updatedState: {
          formId,
          start: saved.start,
          through,
          from: saved.until && until - 1,
          recent: recent.filter(entry => entry.at > through - OVERLAP)
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    parseWithServiceError(
      z.object({ id: graphId }).transform(({ id }) => ({ userId: id })),
      await createClient(ctx, ctx.auth.token).getUserIdentity(),
      'Meta returned an invalid user.'
    )
  ])
  .build();

export const leadCreated = SlateTrigger.create(spec, {
  key: 'lead_created',
  name: 'Lead Created',
  description: 'Runs when someone submits the selected lead ad form.'
})
  .triggerGroup(leadFormSubmissions)
  .scopes(allOf('leads_retrieval', 'ads_management', 'pages_read_engagement'))
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['formId', 'leadId'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'lead.created', id: input.leadId, output: input }))
  .build();
