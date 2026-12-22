import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { GistClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 5 * 60;
const maxPages = 20;
const perPage = 60;
const kinds = ['contact', 'conversation'] as const;
const row = z
  .object({ id: z.union([z.string(), z.number()]), created_at: z.coerce.number() })
  .passthrough();
const eventSchema = z.object({ kind: z.enum(kinds), record: row });
const checkpoint = z.object({
  baseline: z.number(),
  since: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()])),
  resume: z
    .object({
      through: z.number(),
      pages: z.object({ contact: z.number().optional(), conversation: z.number().optional() })
    })
    .optional()
});

export const newRecords = triggerGroup(spec, {
  key: 'new_records',
  name: 'New Contacts and Conversations',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null)
        return { events: [], updatedState: { baseline: now, since: now, seen: [] } };
      const state = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'The saved Gist checkpoint is invalid.'
      );
      const client = new GistClient(ctx.auth);
      const from = Math.max(state.baseline, state.since - overlap);
      const seen = new Map(state.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const through = state.resume?.through ?? now;
      const resume: Partial<Record<(typeof kinds)[number], number>> = {};
      for (const kind of kinds) {
        const first = state.resume ? state.resume.pages[kind] : 1;
        if (first === undefined) continue;
        for (let page = first; ; page++) {
          const params = { order: 'desc', order_by: 'created_at', page, per_page: perPage };
          const response =
            kind === 'contact'
              ? await client.listContacts(params)
              : await client.listConversations(params);
          const rows = parseWithServiceError(
            z.array(row),
            kind === 'contact' ? response.contacts : response.conversations,
            'Gist returned an invalid record list.'
          );
          for (const record of rows) {
            const key = `${kind}:${record.id}`;
            if (record.created_at < from || seen.has(key)) continue;
            seen.set(key, record.created_at);
            events.push({ payload: { kind, record }, idempotencyKey: key });
          }
          const last = rows[rows.length - 1];
          if (!last || rows.length < perPage || last.created_at < from) break;
          // The next poll resumes here. Newer records only push rows to later pages.
          if (page - first + 1 === maxPages) {
            ctx.warn(`gist_poll_${kind}_page_limit`);
            resume[kind] = page;
            break;
          }
        }
      }
      return {
        events: events.reverse(),
        updatedState: Object.keys(resume).length
          ? {
              baseline: state.baseline,
              since: state.since,
              seen: [...seen],
              resume: { through, pages: resume }
            }
          : {
              baseline: state.baseline,
              since: through,
              seen: [...seen].filter(([, at]) => at >= through - overlap)
            }
      };
    }
  })
  .build();

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const time = (seconds: number) => new Date(seconds * 1000).toISOString();

export const contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'New Contact'
})
  .triggerGroup(newRecords)
  .input(eventSchema)
  .output(
    z.object({
      contactId: z.string(),
      type: z.string().optional(),
      name: z.string().optional(),
      email: z.string().optional(),
      createdAt: z.string()
    })
  )
  .eventAttributes(['type'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'contact')
  .map(async ({ input: { record } }) => ({
    type: 'contact.created',
    id: String(record.id),
    output: {
      contactId: String(record.id),
      type: text(record.type),
      name: text(record.name),
      email: text(record.email),
      createdAt: time(record.created_at)
    }
  }))
  .build();

export const conversationCreated = SlateTrigger.create(spec, {
  key: 'conversation_created',
  name: 'New Conversation'
})
  .triggerGroup(newRecords)
  .input(eventSchema)
  .output(
    z.object({
      conversationId: z.string(),
      title: z.string().optional(),
      status: z.string().optional(),
      createdAt: z.string()
    })
  )
  .eventAttributes(['status'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'conversation')
  .map(async ({ input: { record } }) => ({
    type: 'conversation.created',
    id: String(record.id),
    output: {
      conversationId: String(record.id),
      title: text(record.title) ?? text(record.subject),
      status: text(record.status) ?? text(record.state),
      createdAt: time(record.created_at)
    }
  }))
  .build();
