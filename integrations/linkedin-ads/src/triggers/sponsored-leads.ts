import { anyOf, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client, continuation, invalid } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const windowMs = 900_000;
const settleMs = 300_000;
// LinkedIn's Lead Sync program retains lead responses for 365 days (LGF-108).
const retentionMs = 365 * 86_400_000;
const maxPagesPerPoll = 4;
const maxWindowsPerPoll = 3;
const accountId = z.string().regex(/^[1-9]\d*$/);
const ms = z.number().int().safe().nonnegative();
const selection = z.object({
  accountId: accountId.describe('LinkedIn sponsored ad account ID from list_ad_accounts.')
});
const checkpoint = selection.extend({
  from: ms,
  pending: z
    .object({
      until: ms,
      offset: z.number().int().safe().nonnegative(),
      anchor: z.string().min(1).optional()
    })
    .optional()
});
const output = z.object({
  accountId,
  responseId: z.string().min(1),
  leadForm: z.string().regex(/^urn:li:leadGenForm:[1-9]\d*$/),
  versionedLeadGenFormUrn: z
    .string()
    .regex(/^urn:li:versionedLeadGenForm:\(urn:li:leadGenForm:[1-9]\d*,\d+\)$/),
  submittedAt: ms,
  associatedEntity: z.string().min(1).optional()
});
type Event = z.infer<typeof output>;
const eventKey = (event: Event) => JSON.stringify([event.accountId, event.responseId]);

export const sponsoredLeads = triggerGroup(spec, {
  key: 'sponsored_leads',
  name: 'Sponsored Lead Responses',
  eventSchema: output,
  selectionSchema: selection
})
  .routingMatchers(async ctx => [
    { memberId: (await new Client(ctx.auth).getCurrentUser()).sub }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = selection.safeParse(ctx.input.selection);
      if (!selected.success)
        throw invalid('Select a sponsored ad account from list_ad_accounts.');
      const { accountId } = selected.data;
      const now = Date.now();
      if (ctx.input.state === null)
        return { events: [], updatedState: { accountId, from: now } };
      const state = checkpoint.safeParse(ctx.input.state);
      if (!state.success || state.data.accountId !== accountId)
        throw invalid('The lead checkpoint does not match the selected LinkedIn ad account.');
      let { from, pending } = state.data;
      if (
        pending &&
        (pending.until <= from ||
          pending.until > from + windowMs ||
          Boolean(pending.anchor) !== pending.offset > 0)
      )
        throw invalid('The LinkedIn lead continuation has an invalid time range.');
      const earliest = now - retentionMs;
      if (from < earliest) {
        ctx.warn('linkedin_ads_lead_poll_retention_exceeded');
        from = earliest;
        // Expired rows can shift offsets. Retain the end of any surviving range,
        // but restart its paging against the new start time.
        pending =
          pending && pending.until > from ? { until: pending.until, offset: 0 } : undefined;
      }
      const settledThrough = now - settleMs;
      if (from >= settledThrough || (pending && pending.until > settledThrough))
        return { events: [] };

      const client = new Client(ctx.auth);
      const events = new Map<string, Event>();
      const finish = () => ({
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: pending ? { accountId, from, pending } : { accountId, from }
      });
      let pagesLeft = maxPagesPerPoll;
      for (let windows = 0; windows < maxWindowsPerPoll && pagesLeft > 0; windows++) {
        const until = pending?.until ?? Math.min(settledThrough, from + windowMs);
        if (until <= from) break;
        let offset = pending?.offset ?? 0;
        let anchor = pending?.anchor;
        const windowEvents = new Map<string, Event>();
        while (pagesLeft > 0) {
          pagesLeft--;
          // Reread the previous page's last row to detect offset shifts.
          const start = anchor ? offset - 1 : 0;
          const result = await client.getLeadFormResponses({
            accountId,
            startTime: from,
            endTime: until,
            pageSize,
            pageToken: `offset:${start}`
          });
          if (result.paging?.start !== start || result.elements.length > pageSize)
            throw invalid('LinkedIn returned inconsistent lead pagination.');
          if (anchor && result.elements[0]?.id !== anchor) {
            ctx.warn('linkedin_ads_lead_poll_offset_changed');
            // Discard only this window's uncommitted events and retry its range.
            pending = { until, offset: 0 };
            return finish();
          }
          for (const row of anchor ? result.elements.slice(1) : result.elements) {
            if (row.owner.sponsoredAccount !== `urn:li:sponsoredAccount:${accountId}`)
              throw invalid('LinkedIn returned a lead for a different ad account.');
            if (row.testLead || row.submittedAt < from || row.submittedAt >= until) continue;
            const parsed = output.safeParse({
              accountId,
              responseId: row.id,
              leadForm: row.leadForm,
              versionedLeadGenFormUrn: row.versionedLeadGenFormUrn,
              submittedAt: row.submittedAt,
              associatedEntity: row.associatedEntity
            });
            if (!parsed.success)
              throw invalid('LinkedIn returned invalid lead response metadata.');
            windowEvents.set(eventKey(parsed.data), parsed.data);
          }
          const hasMore =
            result.paging.total !== undefined
              ? start + result.elements.length < result.paging.total
              : Boolean(continuation(result, true));
          if (!hasMore) {
            from = until;
            pending = undefined;
            break;
          }
          const last = result.elements.at(-1);
          const nextOffset = start + result.elements.length;
          if (!last || nextOffset <= offset)
            throw invalid('LinkedIn returned a lead page with no pagination progress.');
          offset = nextOffset;
          anchor = last.id;
          pending = { until, offset, anchor };
        }
        for (const [key, event] of windowEvents) events.set(key, event);
      }
      return finish();
    }
  })
  .build();

export const leadSubmitted = SlateTrigger.create(spec, {
  key: 'lead_submitted',
  name: 'Sponsored Lead Submitted'
})
  .triggerGroup(sponsoredLeads)
  .scopes(anyOf('r_marketing_leadgen_automation'))
  .input(output)
  .output(output)
  .eventAttributes(['accountId', 'responseId', 'leadForm'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'lead.submitted', id: eventKey(input), output: input }))
  .build();
