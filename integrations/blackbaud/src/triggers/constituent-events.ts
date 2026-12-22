import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client, parseConstituentSyncLink } from '../lib/client';
import { spec } from '../spec';

const pageSize = 100;
const pageBudget = 5;
const dates = z.string().datetime({ offset: true });
const kind = z.enum(['created', 'updated']);
const constituent = z.object({
  id: z.string().min(1),
  date_added: dates,
  date_modified: dates,
  name: z.string().nullish(),
  type: z.string().nullish()
});
const payload = z.object({ kind, constituent, changedAt: dates });
const page = z.object({
  value: z.array(constituent).max(pageSize),
  next_link: z.string().nullish()
});
const stateSchema = z.object({
  start: dates,
  created: z.string().nullable(),
  updated: z.string().nullable()
});
const toId = (event: z.infer<typeof payload>) =>
  JSON.stringify([event.kind, event.constituent.id, new Date(event.changedAt).toISOString()]);

export const constituentEvents = triggerGroup(spec, {
  key: 'constituent_events',
  name: 'Constituent Events',
  description: 'New and modified constituent records in Raiser’s Edge NXT.',
  eventSchema: payload
})
  .polling({
    intervalSeconds: 1800,
    pollEvents: async ctx => {
      let state =
        ctx.input.state == null
          ? { start: new Date().toISOString(), created: null, updated: null }
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved Blackbaud constituent sync state.'
            );
      let client = new Client(ctx.auth);
      let events: { payload: z.infer<typeof payload>; idempotencyKey: string }[] = [];

      // Drain full pages with separate budgets so a busy feed cannot starve the
      // other. The exact next link is also the checkpoint at a short/empty tail.
      for (let family of kind.options) {
        let seen = new Set<string>();
        let current = state[family];
        if (current) seen.add(parseConstituentSyncLink(current).sortToken);
        for (let index = 0; index < pageBudget; index++) {
          let value = current
            ? await client.resumeConstituentSync(current)
            : await client.listConstituents({
                limit: pageSize,
                includeDeceased: true,
                includeInactive: true,
                ...(family === 'created'
                  ? { dateAdded: state.start }
                  : { lastModified: state.start })
              });
          let result = parseWithServiceError(
            page,
            value,
            'Invalid Blackbaud constituent sync page.'
          );
          if (result.next_link) {
            let { sortToken } = parseConstituentSyncLink(result.next_link);
            if (result.value.length && seen.has(sortToken)) {
              throw createApiServiceError(
                'Blackbaud repeated a non-empty constituent sync page.'
              );
            }
            seen.add(sortToken);
            current = result.next_link;
            state[family] = current;
          } else if (result.value.length) {
            throw createApiServiceError(
              'Blackbaud omitted the cursor for a constituent sync page.'
            );
          }
          for (let record of result.value) {
            let changedAt = family === 'created' ? record.date_added : record.date_modified;
            if (Date.parse(changedAt) < Date.parse(state.start)) continue;
            if (
              family === 'updated' &&
              Date.parse(record.date_modified) <= Date.parse(record.date_added)
            )
              continue;
            let event = { kind: family, constituent: record, changedAt };
            events.push({ payload: event, idempotencyKey: toId(event) });
          }
          if (result.value.length < pageSize) break;
          if (index + 1 === pageBudget)
            ctx.warn(`blackbaud_constituent_poll_page_budget_${family}`);
        }
      }
      return { events, updatedState: state };
    }
  })
  // Each poll uses only its own connection credentials and persisted feed links.
  .routingMatchers(async () => [])
  .build();

const constituentTrigger = (family: z.infer<typeof kind>, name: string) =>
  SlateTrigger.create(spec, { key: `constituent_${family}`, name })
    .triggerGroup(constituentEvents)
    .input(payload)
    .output(
      z.object({
        constituentId: z.string(),
        changedAt: dates,
        constituent
      })
    )
    .eventAttributes(['constituentId'])
    .matches(value => payload.safeParse(value).data?.kind === family)
    .map(async ctx => ({
      type: `constituent.${family}`,
      id: toId(ctx.input),
      output: {
        constituentId: ctx.input.constituent.id,
        changedAt: ctx.input.changedAt,
        constituent: ctx.input.constituent
      }
    }))
    .build();

export const constituentCreated = constituentTrigger('created', 'Constituent Created');
export const constituentUpdated = constituentTrigger('updated', 'Constituent Updated');
