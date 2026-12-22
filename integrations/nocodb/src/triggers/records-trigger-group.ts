import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const resourceId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
const target = z.object({ instance: z.url(), baseId: resourceId, tableId: resourceId });
const registration = target.extend({
  hookId: resourceId,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
const cursor = z.object({
  instance: z.url(),
  workspaces: z.array(resourceId).max(25),
  workspaceIndex: z.number().int().min(0).max(24),
  offset: z.number().int().min(0).max(250),
  pages: z.number().int().min(0).max(49),
  partial: z.boolean()
});
const idList = z.object({ list: z.array(z.object({ id: resourceId })) });
const tablesSchema = z.object({
  list: z.array(z.object({ id: resourceId, base_id: resourceId, title: z.string() }))
});
const basesSchema = idList.extend({
  pageInfo: z.object({ isLastPage: z.boolean() })
});
const cleanupHook = z.object({
  id: resourceId,
  table_id: resourceId,
  title: z.string(),
  notification: z.object({
    type: z.literal('URL'),
    payload: z.object({ path: z.string() })
  })
});
const createdHook = z.object({
  id: resourceId,
  table_id: resourceId,
  event: z.literal('record'),
  active: z.literal(true),
  operation: z.array(z.string()),
  notification: z.object({
    type: z.literal('URL'),
    payload: z.object({
      path: z.string(),
      method: z.literal('POST'),
      body: z.string(),
      headers: z.array(z.object({ name: z.string(), value: z.string(), enabled: z.boolean() }))
    })
  })
});
const operations = ['insert', 'update', 'delete'] as const;
const eventType = z.enum([
  'records.after.insert',
  'records.after.update',
  'records.after.delete'
]);
const row = z.record(z.string(), z.unknown());
const eventSchema = z.object({
  type: eventType,
  id: z.string().min(1).max(128),
  version: z.literal('v3'),
  data: z.object({
    table_id: resourceId,
    table_name: z.string(),
    view_id: resourceId.nullish(),
    rows: z.array(row),
    previous_rows: z.array(row).nullish()
  })
});
const output = z.object({
  tableId: resourceId,
  tableName: z.string(),
  viewId: resourceId.nullable(),
  rows: z.array(row),
  previousRows: z.array(row).nullable()
});
const secretHeader = 'X-Webhook-Secret';
const bodyTemplate = '{{ json event }}';
const identifier = (value: z.infer<typeof target>) =>
  JSON.stringify([value.instance, value.baseId, value.tableId]);
const instanceUrl = (value: string) =>
  new URL(parseWithServiceError(z.url(), value, 'Invalid NocoDB instance URL.')).href.replace(
    /\/+$/,
    ''
  );
const unauthorized = (error: unknown) =>
  [403, 404].includes(Number(getUpstreamErrorStatus(error)));

export let recordEvents = triggerGroup(spec, {
  key: 'record_events',
  name: 'Record Events',
  description: 'Watch records inserted, updated, or deleted in NocoDB tables.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        let instance = instanceUrl(ctx.config.baseUrl);
        let client = new Client({ baseUrl: instance, token: ctx.auth.token });
        let page: z.infer<typeof cursor>;
        if (ctx.input.pageToken === null) {
          let { list } = parseWithServiceError(
            idList,
            await client.listTriggerWorkspaces(),
            'NocoDB returned an invalid workspace list.'
          );
          let workspaces = [...new Set(list.map(item => item.id))].sort();
          page = {
            instance,
            workspaces: workspaces.slice(0, 25),
            workspaceIndex: 0,
            offset: 0,
            pages: 0,
            partial: workspaces.length > 25
          };
          if (!page.workspaces.length) return { targets: [], nextPageToken: null };
        } else {
          page = parseWithServiceError(
            cursor,
            ctx.input.pageToken,
            'Invalid NocoDB discovery cursor.'
          );
        }
        let workspaceId = page.workspaces[page.workspaceIndex];
        if (!workspaceId || instance !== page.instance)
          throw createApiServiceError('Invalid NocoDB discovery cursor for this instance.');

        let targets = new Map<
          string,
          {
            webhookTargetIdentifier: string;
            webhookTargetPayload: z.infer<typeof target>;
            name: string;
            metadata: { tableId: string; baseId: string };
            targetOwnership: 'single_user';
          }
        >();
        let last = true;
        let offset = page.offset;
        let bases: unknown;
        try {
          bases = await client.listTriggerBases(workspaceId, 10, page.offset);
        } catch (error) {
          if (!unauthorized(error)) throw error;
        }
        if (bases !== undefined) {
          let { list, pageInfo } = parseWithServiceError(
            basesSchema,
            bases,
            'NocoDB returned an invalid base page.'
          );
          last = pageInfo.isLastPage;
          offset += list.length;
          if (!last && !list.length)
            throw createApiServiceError('NocoDB did not advance to the next base page.');
          for (let baseId of new Set(list.map(base => base.id))) {
            let response: unknown;
            try {
              response = await client.listTriggerTables(baseId);
            } catch (error) {
              if (!unauthorized(error) && Number(getUpstreamErrorStatus(error)) !== 422)
                throw error;
              continue;
            }
            let { list: tables } = parseWithServiceError(
              tablesSchema,
              response,
              'NocoDB returned an invalid table list.'
            );
            for (let table of tables) {
              if (table.base_id !== baseId)
                throw createApiServiceError('NocoDB returned a table from a different base.');
              let value = { instance, baseId, tableId: table.id };
              let id = identifier(value);
              targets.set(id, {
                webhookTargetIdentifier: id,
                webhookTargetPayload: value,
                name: table.title,
                metadata: { baseId, tableId: table.id },
                targetOwnership: 'single_user'
              });
            }
          }
        }
        let partial = page.partial || (!last && offset >= 250);
        let next =
          last || offset >= 250
            ? { workspaceIndex: page.workspaceIndex + 1, offset: 0 }
            : { workspaceIndex: page.workspaceIndex, offset };
        let more = next.workspaceIndex < page.workspaces.length;
        if (more && page.pages === 49) partial = true;
        if (partial) ctx.warn('nocodb_webhook_discovery_capped');
        return {
          targets: [...targets.values()],
          nextPageToken:
            more && page.pages < 49
              ? { ...page, ...next, partial, pages: page.pages + 1 }
              : null,
          isPartial: partial
        };
      },
      webhookRegister: async ctx => {
        let value = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid NocoDB webhook target.'
        );
        let instance = instanceUrl(ctx.config.baseUrl);
        if (
          value.instance !== instance ||
          identifier(value) !== ctx.input.webhookTargetIdentifier
        )
          throw createApiServiceError(
            'The NocoDB webhook target does not match this instance and table.'
          );
        let url = parseWithServiceError(
          z.url().refine(value => {
            let parsed = new URL(value);
            return (
              parsed.protocol === 'https:' &&
              !parsed.username &&
              !parsed.password &&
              !parsed.hash
            );
          }),
          ctx.input.webhookUrl,
          'An HTTPS callback URL without credentials or a fragment is required.'
        );
        let client = new Client({ baseUrl: instance, token: ctx.auth.token });
        let { list } = parseWithServiceError(
          tablesSchema,
          await client.listTriggerTables(value.baseId),
          'NocoDB returned an invalid table list.'
        );
        if (!list.some(table => table.id === value.tableId && table.base_id === value.baseId))
          throw createApiServiceError('The NocoDB table is no longer available in this base.');

        let secret = randomBytes(32).toString('hex');
        let headers = [
          { name: 'Content-Type', value: 'application/json', enabled: true },
          { name: secretHeader, value: secret, enabled: true }
        ];
        let title = `Record event delivery ${randomBytes(12).toString('hex')}`;
        const reconcileFailedCreate = async () => {
          let { list } = parseWithServiceError(
            z.object({ list: z.array(z.unknown()) }),
            await client.listTriggerHooks(value.baseId, value.tableId),
            'NocoDB did not confirm the failed webhook registration.'
          );
          for (let item of list) {
            let parsed = cleanupHook.safeParse(item);
            if (
              parsed.success &&
              parsed.data.table_id === value.tableId &&
              parsed.data.title === title &&
              parsed.data.notification.payload.path === url
            ) {
              await client.deleteTriggerHook(value.baseId, parsed.data.id);
            }
          }
        };
        let response: unknown;
        try {
          response = await client.createTriggerHook(value.baseId, value.tableId, {
            title,
            event: 'record',
            operation: [...operations],
            active: true,
            notification: {
              type: 'URL',
              payload: { path: url, method: 'POST', body: bodyTemplate, headers }
            }
          });
        } catch (error) {
          let status = Number(getUpstreamErrorStatus(error));
          if (!Number.isFinite(status) || status >= 500) await reconcileFailedCreate();
          throw error;
        }
        let hook = createdHook.safeParse(response);
        if (
          !hook.success ||
          hook.data.table_id !== value.tableId ||
          hook.data.operation.length !== operations.length ||
          !operations.every(op => hook.data.operation.includes(op)) ||
          hook.data.notification.payload.path !== url ||
          hook.data.notification.payload.body !== bodyTemplate ||
          !headers.every(expected => {
            let actual = hook.data.notification.payload.headers.filter(
              h => h.name.toLowerCase() === expected.name.toLowerCase()
            );
            return (
              actual.length === 1 && actual[0]?.enabled && actual[0].value === expected.value
            );
          })
        ) {
          let id = z.object({ id: resourceId }).safeParse(response);
          if (id.success) await client.deleteTriggerHook(value.baseId, id.data.id);
          else await reconcileFailedCreate();
          throw createApiServiceError(
            'NocoDB did not confirm the requested webhook configuration.'
          );
        }
        return {
          webhookRegistrationIdentifier: hook.data.id,
          webhookRegistrationPayload: { ...value, hookId: hook.data.id, secret }
        };
      },
      webhookUnregister: async ctx => {
        let value = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved NocoDB webhook.'
        );
        let instance = instanceUrl(ctx.config.baseUrl);
        if (
          value.instance !== instance ||
          (ctx.input.webhookRegistrationIdentifier &&
            ctx.input.webhookRegistrationIdentifier !== value.hookId)
        )
          throw createApiServiceError(
            'The saved NocoDB webhook does not match this instance.'
          );
        let client = new Client({ baseUrl: instance, token: ctx.auth.token });
        try {
          await client.deleteTriggerHook(value.baseId, value.hookId);
        } catch (error) {
          if (Number(getUpstreamErrorStatus(error)) !== 404) throw error;
          let { list } = parseWithServiceError(
            idList,
            await client.listTriggerHooks(value.baseId, value.tableId),
            'NocoDB did not confirm whether the webhook still exists.'
          );
          if (list.some(item => item.id === value.hookId)) throw error;
        }
        return {};
      }
    },
    process: async ctx => {
      let saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      let req = ctx.input.request;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        ctx.warn(`nocodb_webhook_${reason}`);
        return skipWebhook(`nocodb_webhook_${reason}`, { status, headers, body: '' });
      };
      if (!saved.success) return skip('registration_invalid', 500);
      if (req.method !== 'POST') return skip('method_not_allowed', 405, { Allow: 'POST' });
      let secret = req.headers.get(secretHeader);
      if (
        !secret ||
        !/^[a-f0-9]{64}$/.test(secret) ||
        !timingSafeStringEqual(secret, saved.data.secret)
      )
        return skip('secret_invalid', 401);

      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await req.arrayBuffer())
        );
      } catch {
        return skip('body_invalid', 400);
      }
      let envelope = z.object({ type: z.string(), version: z.string() }).safeParse(raw);
      if (!envelope.success) return skip('envelope_invalid', 400);
      if (envelope.data.version !== 'v3' || !eventType.safeParse(envelope.data.type).success)
        return skip('event_unsupported', 200);
      let parsed = eventSchema.safeParse(raw);
      if (!parsed.success) return skip('envelope_invalid', 400);
      if (parsed.data.data.table_id !== saved.data.tableId) return skip('table_mismatch', 403);
      return {
        events: [{ payload: parsed.data, matchers: [], idempotencyKey: parsed.data.id }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic subscriptions route by the registered table.
  .build();

const recordTrigger = (type: z.infer<typeof eventType>, key: string, name: string) => {
  const input = eventSchema.extend({ type: z.literal(type) });
  return SlateTrigger.create(spec, {
    key,
    name,
    description: `Runs when ${name.toLowerCase()} in NocoDB.`
  })
    .triggerGroup(recordEvents)
    .input(input)
    .output(output)
    .eventAttributes(['tableId', 'viewId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: event }) => ({
      type: event.type,
      id: event.id,
      output: {
        tableId: event.data.table_id,
        tableName: event.data.table_name,
        viewId: event.data.view_id ?? null,
        rows: event.data.rows,
        previousRows: event.data.previous_rows ?? null
      }
    }))
    .build();
};

export let recordTriggers = [
  recordTrigger('records.after.insert', 'records_inserted', 'Records Inserted'),
  recordTrigger('records.after.update', 'records_updated', 'Records Updated'),
  recordTrigger('records.after.delete', 'records_deleted', 'Records Deleted')
];
