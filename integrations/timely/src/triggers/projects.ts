import {
  anyOf,
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { TimelyClient } from '../lib/client';
import { spec } from '../spec';

const LOOKBACK_SECONDS = 60 * 60;
const PAGE_SIZE = 50;
const MAX_PAGES = 4;
const id = z.int().positive();
const timestamp = z.int().nonnegative().max(8_640_000_000_000);
const workspace = z.object({ id, name: z.string().nullish() });
const selectionSchema = z.object({ accountId: id.describe('Timely workspace to watch.') });
const project = z.object({
  id,
  account_id: id,
  name: z.string(),
  active: z.boolean(),
  created_at: timestamp,
  updated_at: timestamp,
  external_id: z.string().nullish(),
  lifecycle_status: z.string().nullish(),
  created_from: z.string().nullish()
});
const output = z.object({
  accountId: id,
  projectId: id,
  name: z.string(),
  active: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  externalId: z.string().nullable(),
  status: z.string().nullable(),
  createdFrom: z.string().nullable()
});
const eventId = (value: z.infer<typeof output>) =>
  `${value.accountId}:${value.projectId}:created`;
const iso = (seconds: number) => new Date(seconds * 1_000).toISOString();
const listAccounts = async (token: string) =>
  parseWithServiceError(
    z.array(workspace),
    await new TimelyClient({ accountId: '', token }).getAccounts(),
    'Timely returned an invalid workspace list.'
  );

export const projectEvents = triggerGroup(spec, {
  key: 'projects',
  name: 'Projects',
  eventSchema: output,
  selectionSchema
})
  .selectionOptions({
    accountId: {
      list: async ctx => {
        if (ctx.input.pageToken !== null) {
          throw createApiServiceError('Invalid Timely workspace page token.');
        }
        const query = ctx.input.query?.trim().toLowerCase();
        const accounts = await listAccounts(ctx.auth.token);
        const labels = new Map(
          accounts.map(account => [account.id, account.name || `Workspace ${account.id}`])
        );
        return {
          options: [...labels]
            .filter(
              ([id, label]) =>
                !query || label.toLowerCase().includes(query) || String(id) === query
            )
            .map(([value, label]) => ({ value, label })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { accountId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Timely workspace for project events.'
      );
      const now = Math.floor(Date.now() / 1_000);
      const cutoff = now - LOOKBACK_SECONDS;
      const client = new TimelyClient({ accountId: String(accountId), token: ctx.auth.token });
      const events = new Map<string, z.infer<typeof output>>();
      for (let page = 0; page < MAX_PAGES; page++) {
        const rows = parseWithServiceError(
          z.array(project).max(PAGE_SIZE),
          await client.listProjects({
            limit: PAGE_SIZE,
            offset: page * PAGE_SIZE,
            state: 'all',
            relation: 'all',
            updatedAfter: iso(cutoff - 1),
            totals: false
          }),
          'Timely returned an invalid project list.'
        );
        // The API filters by updates, but creation time determines eligibility.
        // Do not infer the order of creation from an offset page.
        for (const row of rows) {
          if (row.account_id !== accountId) {
            throw createApiServiceError(
              'Timely returned a project from a different workspace.'
            );
          }
          if (row.created_at < cutoff || row.created_at > now) continue;
          const payload = {
            accountId,
            projectId: row.id,
            name: row.name,
            active: row.active,
            createdAt: iso(row.created_at),
            updatedAt: iso(row.updated_at),
            externalId: row.external_id ?? null,
            status: row.lifecycle_status ?? null,
            createdFrom: row.created_from ?? null
          };
          events.set(eventId(payload), payload);
        }
        if (rows.length < PAGE_SIZE) break;
        if (page === MAX_PAGES - 1) ctx.warn('timely_project_poll_page_limit');
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload }))
      };
    }
  })
  .routingMatchers(async ctx =>
    [...new Set((await listAccounts(ctx.auth.token)).map(account => account.id))].map(
      accountId => ({
        accountId
      })
    )
  )
  .build();

export const projectCreated = SlateTrigger.create(spec, {
  key: 'project_created',
  name: 'Project Created'
})
  .scopes(anyOf('manage'))
  .triggerGroup(projectEvents)
  .input(output)
  .output(output)
  .eventAttributes(['accountId', 'projectId', 'externalId', 'status'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'project.created', id: eventId(input), output: input }))
  .build();
