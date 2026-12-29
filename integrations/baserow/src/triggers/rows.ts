import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { getClient, resolveBaseUrl } from '../lib/client';
import { spec } from '../spec';

const secretHeader = 'x-webhook-secret';
const types = ['rows.created', 'rows.updated', 'rows.deleted'] as const;

const id = z.number().int().positive();
const targetSchema = z.object({ baseUrl: z.string(), tableId: id });
const registrationSchema = targetSchema.extend({ webhookId: id, secret: z.string().min(32) });
const createdSchema = z.object({ id, url: z.string() });
const row = z.object({ id: z.number().int() }).passthrough();
const deliverySchema = z.object({
  table_id: id,
  database_id: id.nullish(),
  workspace_id: id.nullish(),
  event_id: z.string().min(1),
  event_type: z.string(),
  items: z.array(row).nullish(),
  old_items: z.array(row).nullish(),
  row_ids: z.array(z.number().int()).nullish()
});
const eventSchema = z.object({
  eventId: z.string(),
  eventType: z.enum(types),
  tableId: z.number(),
  databaseId: z.number().nullable(),
  rowId: z.number(),
  row: z.record(z.string(), z.unknown()).nullable(),
  previousRow: z.record(z.string(), z.unknown()).nullable()
});

const targetIdentifier = (baseUrl: string, tableId: number) =>
  `baserow:${baseUrl}:table:${tableId}`;

const matchesSecret = (received: string, expected: string) => {
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

export const rowEvents = triggerGroup(spec, {
  key: 'row_events',
  name: 'Row Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const client = getClient(ctx);
        const baseUrl = resolveBaseUrl(ctx.auth.baseUrl, ctx.config.baseUrl);
        const token = ctx.input.pageToken;
        if (token !== null && !/^\d+$/.test(token))
          throw createApiServiceError('Unexpected Baserow page token.');
        const workspaces = (await client.listWorkspaces()).sort((a, b) => a.id - b.id);
        const index = Number(token ?? 0);
        const workspace = workspaces[index];
        if (!workspace) return { targets: [], nextPageToken: null };
        const databases = (await client.listApplications(workspace.id)).filter(
          app => app.type === 'database'
        );
        const targets: {
          name: string;
          webhookTargetIdentifier: string;
          webhookTargetPayload: { baseUrl: string; tableId: number };
          metadata: { tableId: number; databaseId: number };
          targetOwnership: 'multi_user';
        }[] = [];
        for (const database of databases) {
          for (const table of await client.listTables(database.id)) {
            targets.push({
              name: `${database.name} / ${table.name}`,
              webhookTargetIdentifier: targetIdentifier(baseUrl, table.id),
              webhookTargetPayload: { baseUrl, tableId: table.id },
              metadata: { tableId: table.id, databaseId: database.id },
              targetOwnership: 'multi_user'
            });
          }
        }
        return {
          targets,
          nextPageToken: index + 1 < workspaces.length ? String(index + 1) : null
        };
      },
      webhookRegister: async ctx => {
        const target = targetSchema.safeParse(ctx.input.webhookTargetPayload);
        const baseUrl = resolveBaseUrl(ctx.auth.baseUrl, ctx.config.baseUrl);
        if (
          !target.success ||
          target.data.baseUrl !== baseUrl ||
          ctx.input.webhookTargetIdentifier !== targetIdentifier(baseUrl, target.data.tableId)
        )
          throw createApiServiceError('Invalid Baserow table target.');
        const secret = randomBytes(32).toString('hex');
        const client = getClient(ctx);
        const created = parseWithServiceError(
          createdSchema,
          await client.createWebhook(target.data.tableId, {
            name: 'Row events',
            url: ctx.input.webhookUrl,
            events: [...types],
            headers: { [secretHeader]: secret }
          }),
          'Baserow returned an invalid webhook.'
        );
        if (created.url !== ctx.input.webhookUrl) {
          await client.deleteWebhook(created.id);
          throw createApiServiceError('Baserow did not create the requested webhook.');
        }
        return {
          webhookRegistrationIdentifier: String(created.id),
          webhookRegistrationPayload: {
            baseUrl,
            tableId: target.data.tableId,
            webhookId: created.id,
            secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
        if (!saved.success)
          throw createApiServiceError('Invalid saved Baserow webhook registration.');
        if (saved.data.baseUrl !== resolveBaseUrl(ctx.auth.baseUrl, ctx.config.baseUrl))
          throw createApiServiceError('The Baserow instance does not match this webhook.');
        try {
          await getClient(ctx).deleteWebhook(saved.data.webhookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
        }
      }
    },
    process: async ctx => {
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success)
        return skipWebhook('baserow_webhook_registration_invalid', { status: 500 });
      const request = ctx.input.request;
      if (!matchesSecret(request.headers.get(secretHeader) ?? '', saved.data.secret))
        return skipWebhook('baserow_webhook_secret_invalid', { status: 401 });
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return skipWebhook('baserow_webhook_body_invalid', { status: 400 });
      }
      const delivery = deliverySchema.safeParse(body);
      if (!delivery.success)
        return skipWebhook('baserow_webhook_body_invalid', { status: 400 });
      const data = delivery.data;
      const eventType = types.find(type => type === data.event_type);
      if (!eventType || data.table_id !== saved.data.tableId)
        return skipWebhook('baserow_webhook_event_unsupported', { status: 200 });
      const previous = new Map(data.old_items?.map(item => [item.id, item]));
      const rows =
        eventType === 'rows.deleted'
          ? (data.row_ids ?? []).map(rowId => ({ rowId, row: null }))
          : (data.items ?? []).map(item => ({ rowId: item.id, row: item }));
      return {
        events: rows.map(({ rowId, row }) => ({
          payload: {
            eventId: data.event_id,
            eventType,
            tableId: data.table_id,
            databaseId: data.database_id ?? null,
            rowId,
            row,
            previousRow: previous.get(rowId) ?? null
          },
          // Baserow reuses one event_id for every webhook a change calls, including
          // those of linked tables, where row IDs can repeat.
          idempotencyKey: `${data.event_id}:${data.table_id}:${rowId}`,
          matchers: []
        })),
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const rowTriggers = [
  { type: types[0], key: 'row_created', name: 'Row Created', output: 'row.created' },
  { type: types[1], key: 'row_updated', name: 'Row Updated', output: 'row.updated' },
  { type: types[2], key: 'row_deleted', name: 'Row Deleted', output: 'row.deleted' }
].map(({ type, key, name, output }) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(rowEvents)
    .input(eventSchema)
    .output(eventSchema.omit({ eventId: true, eventType: true }))
    .eventAttributes(['tableId', 'rowId'])
    .matches(payload => eventSchema.safeParse(payload).data?.eventType === type)
    .map(async ({ input }) => {
      const { eventId, eventType: _, ...rest } = input;
      return { type: output, id: `${eventId}:${input.tableId}:${input.rowId}`, output: rest };
    })
    .build()
);
