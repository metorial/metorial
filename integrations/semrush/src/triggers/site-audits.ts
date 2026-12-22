import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { SemrushSiteAuditClient } from '../lib/site-audit-client';
import { spec } from '../spec';

const campaignId = z.number().int().positive();
const reportId = z.string().min(1).max(128);
const timestamp = z.iso.datetime();
const selectionSchema = z.object({
  campaignId: campaignId.describe(
    'Numeric ID in the selected Semrush project URL, with Site Audit enabled.'
  )
});
const campaignSchema = z.object({
  meta: z.object({ success: z.literal(true) }),
  data: z.object({
    campaign_id: campaignId,
    name: z.string(),
    last_audit_at: timestamp.nullish(),
    last_success_audit_report_id: reportId.nullish(),
    last_failed_audit_at: timestamp.nullish()
  })
});
const checkpointSchema = z.object({
  campaignId,
  lastAuditAt: timestamp.nullable(),
  reportId: reportId.nullable(),
  failedAt: timestamp.nullable()
});
const baseSchema = z.object({ campaignId, campaignName: z.string() });
const successSchema = baseSchema.extend({
  type: z.literal('finished'),
  auditReportId: reportId
});
const failureSchema = baseSchema.extend({ type: z.literal('failed'), failedAt: timestamp });
const eventSchema = z.discriminatedUnion('type', [successSchema, failureSchema]);
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.type}:${event.campaignId}:${event.type === 'finished' ? event.auditReportId : event.failedAt}`;

export const siteAudits = triggerGroup(spec, {
  key: 'site_audits',
  name: 'Site Audits',
  description: 'Watch an existing Site Audit campaign for new reports or failed audits.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      if (ctx.auth.authType !== 'api_key')
        throw createApiServiceError(
          'Connect with a Semrush API key that has Projects API access.'
        );
      const { campaignId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select the project ID of an existing Site Audit campaign.'
      );
      const saved =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              checkpointSchema,
              ctx.input.state,
              'Invalid Semrush audit checkpoint.'
            );
      const { data } = parseWithServiceError(
        campaignSchema,
        await new SemrushSiteAuditClient(ctx.auth.token).getCampaign(campaignId),
        'Semrush returned an invalid Site Audit campaign.'
      );
      if (data.campaign_id !== campaignId)
        throw createApiServiceError('Semrush returned a different Site Audit campaign.');

      const previous = saved?.campaignId === campaignId ? saved : null;
      const lastAuditAt = data.last_audit_at;
      if (
        lastAuditAt &&
        previous?.lastAuditAt &&
        Date.parse(lastAuditAt) < Date.parse(previous.lastAuditAt)
      )
        return { events: [] };
      const updatedState = {
        campaignId,
        lastAuditAt: lastAuditAt ?? previous?.lastAuditAt ?? null,
        reportId: data.last_success_audit_report_id ?? previous?.reportId ?? null,
        failedAt: previous?.failedAt ?? null
      };
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const add = (payload: z.infer<typeof eventSchema>) =>
        events.push({ payload, idempotencyKey: eventId(payload) });
      const base = { campaignId, campaignName: data.name };
      if (previous && updatedState.reportId && updatedState.reportId !== previous.reportId)
        add({ ...base, type: 'finished', auditReportId: updatedState.reportId });

      const failedAt = data.last_failed_audit_at;
      if (
        failedAt &&
        (!updatedState.failedAt || Date.parse(failedAt) > Date.parse(updatedState.failedAt))
      ) {
        if (previous) add({ ...base, type: 'failed', failedAt });
        updatedState.failedAt = failedAt;
      }
      return { events, updatedState };
    }
  })
  .routingMatchers(async ctx =>
    ctx.auth.authType === 'api_key'
      ? [
          {
            credentialId: createHash('sha256')
              .update(`semrush-audit:${ctx.auth.token}`)
              .digest('hex')
          }
        ]
      : []
  )
  .build();

export const siteAuditFinished = SlateTrigger.create(spec, {
  key: 'site_audit_finished',
  name: 'Site Audit Finished',
  description: 'The campaign published a new successful Site Audit report.'
})
  .triggerGroup(siteAudits)
  .authMethods(['api_key'])
  .input(successSchema)
  .output(successSchema.omit({ type: true }))
  .eventAttributes(['campaignId', 'auditReportId'])
  .matches(value => successSchema.safeParse(value).success)
  .map(async ({ input }) => {
    const { type, ...output } = input;
    return { type: `site_audit.${type}`, id: eventId(input), output };
  })
  .build();

export const siteAuditFailed = SlateTrigger.create(spec, {
  key: 'site_audit_failed',
  name: 'Site Audit Failed',
  description: 'A new failed run was recorded for the campaign.'
})
  .triggerGroup(siteAudits)
  .authMethods(['api_key'])
  .input(failureSchema)
  .output(failureSchema.omit({ type: true }))
  .eventAttributes(['campaignId'])
  .matches(value => failureSchema.safeParse(value).success)
  .map(async ({ input }) => {
    const { type, ...output } = input;
    return { type: `site_audit.${type}`, id: eventId(input), output };
  })
  .build();
