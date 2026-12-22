import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.number().int().positive();
const outputSchema = z.object({
  id,
  prospectId: id.nullish(),
  mailboxId: id.nullish(),
  campaignIds: z.array(id),
  receivedAt: z.iso.datetime({ offset: true }),
  subject: z.string().nullish(),
  from: z.string().nullish(),
  bounced: z.boolean()
});
const pageSchema = z.object({
  content: z
    .array(
      z.object({
        id,
        prospect_id: outputSchema.shape.prospectId,
        mailbox_id: outputSchema.shape.mailboxId,
        campaigns: z.array(z.object({ id })).optional(),
        stamp: outputSchema.shape.receivedAt,
        subject: outputSchema.shape.subject,
        from_email: outputSchema.shape.from,
        bounced: outputSchema.shape.bounced
      })
    )
    .max(50),
  pagination: z.object({ next_page_cursor: z.string().min(1).nullable() })
});
const stateSchema = z.object({
  company: z.string(),
  through: z.number().int().nonnegative(),
  seen: z.array(z.tuple([id, z.number()])).max(1_000)
});
const overlap = 45 * 60_000;
const connectionId = (token: string, companyId?: string) =>
  // Keep the existing identity for direct accounts with no company header.
  seenEntryKey(companyId ? JSON.stringify(['woodpecker-company', token, companyId]) : token);

export let inboxEvents = triggerGroup(spec, {
  key: 'inbox_events',
  name: 'Inbox Events',
  eventSchema: outputSchema
})
  .routingMatchers(async ctx => [
    { connection: connectionId(ctx.auth.token, ctx.config.companyId) }
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Woodpecker inbox checkpoint is invalid.'
            );
      let company = String(ctx.config.companyId ?? '');
      if (state && state.company !== company)
        throw createApiServiceError(
          'The Woodpecker agency company does not match the saved inbox checkpoint.'
        );
      let through = Date.now();
      if (state && through <= state.through) return { events: [] };
      let from = (state?.through ?? through) - overlap;
      let seen = new Map(state?.seen);
      let client = new Client({ token: ctx.auth.token, companyId: ctx.config.companyId });
      let events: { payload: z.infer<typeof outputSchema>; idempotencyKey: string }[] = [];
      let cursors = new Set<string>();
      let cursor: string | null = null;
      let last = Number.POSITIVE_INFINITY;
      for (let page = 0; page < 20; page++) {
        let response: z.infer<typeof pageSchema> = parseWithServiceError(
          pageSchema,
          await client.listInboxEventsPage({
            per_page: 50,
            ...(cursor ? { next_page_cursor: cursor } : {})
          }),
          'Woodpecker returned an invalid inbox page.'
        );
        for (let row of response.content) {
          let at = Date.parse(row.stamp);
          if (at > last)
            throw createApiServiceError('Woodpecker returned inbox messages out of order.');
          last = at;
          if (at < from || at >= through || seen.has(row.id)) continue;
          seen.set(row.id, at);
          if (state)
            events.push({
              idempotencyKey: String(row.id),
              payload: {
                id: row.id,
                prospectId: row.prospect_id,
                mailboxId: row.mailbox_id,
                campaignIds: [...new Set(row.campaigns?.map(campaign => campaign.id))],
                receivedAt: row.stamp,
                subject: row.subject,
                from: row.from_email,
                bounced: row.bounced
              }
            });
        }
        cursor = response.pagination.next_page_cursor;
        if (!cursor || last < from) {
          let retained = [...seen].filter(([, at]) => at >= through - overlap);
          if (retained.length > 1_000)
            throw createApiServiceError(
              'The Woodpecker inbox window exceeded its deduplication limit.'
            );
          return { events, updatedState: { company, through, seen: retained } };
        }
        assertNewPageToken(cursors, cursor, () =>
          createApiServiceError('Woodpecker repeated an inbox cursor.')
        );
      }
      throw createApiServiceError('The Woodpecker inbox window exceeded the page limit.');
    }
  })
  .build();

export let inboxMessageReceived = SlateTrigger.create(spec, {
  key: 'inbox_message_received',
  name: 'Inbox Message Received',
  description: 'Watch new messages available in the connected Woodpecker inbox.'
})
  .triggerGroup(inboxEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['id', 'mailboxId', 'prospectId', 'campaignIds', 'bounced'])
  .matches(payload => outputSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'inbox.message_received',
    id: String(input.id),
    output: input
  }))
  .build();
