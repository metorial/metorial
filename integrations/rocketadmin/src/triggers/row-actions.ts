import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import {
  createRocketadminClient,
  hasRocketadminSession,
  type RocketadminClient
} from '../lib/client';
import { spec } from '../spec';

const operations = [
  ['ADD_ROW', 'row_add_action', 'Row Add Action', 'row.add_action'],
  ['UPDATE_ROW', 'row_update_action', 'Row Update Action', 'row.update_action'],
  ['DELETE_ROW', 'row_delete_action', 'Row Delete Action', 'row.delete_action']
] as const;
const operationSchema = z.enum(operations.map(([operation]) => operation));
const text = z.string().min(1);
const tableName = text.max(255);
const identifier = z.uuid();
// New connections get an 8-character nanoid; older ones keep a UUID.
const connectionIdentifier = z.union([identifier, z.string().regex(/^[A-Za-z0-9_-]{8}$/)]);
const targetSchema = z.object({
  instance: z.url(),
  connectionId: connectionIdentifier,
  tableName,
  operation: operationSchema
});
const savedSchema = targetSchema.extend({
  ruleId: identifier,
  actionId: identifier,
  signingKey: text
});
const cursorSchema = z.object({
  connectionId: connectionIdentifier,
  lastTable: tableName.nullable(),
  pages: z.number().int().min(1).max(49)
});
const connectionSchema = z.object({
  accessLevel: z.string(),
  connection: z.object({
    id: connectionIdentifier,
    title: z.string().nullable().optional(),
    masterEncryption: z.boolean().nullable().optional(),
    isFrozen: z.boolean().nullable().optional(),
    isTestConnection: z.boolean().nullable().optional(),
    signing_key: text.nullable().optional()
  })
});
const connectionResultSchema = z.object({ connections: z.array(connectionSchema) });
const ruleSchema = z.object({
  id: identifier,
  title: text,
  table_name: tableName,
  table_actions: z.tuple([
    z.object({ id: identifier, method: z.literal('URL'), url: z.string() })
  ]),
  events: z.tuple([
    z.object({
      event: operationSchema,
      type: z.literal('single'),
      require_confirmation: z.literal(false)
    })
  ])
});
const outputSchema = z.object({
  connectionId: connectionIdentifier,
  tableName,
  actionId: identifier,
  actorId: text.nullable(),
  actorKind: z.enum(['rocketadmin_user', 'sitenova_visitor']).nullable(),
  visitorId: text.nullable(),
  occurredAt: z.iso.datetime(),
  primaryKeys: z.array(z.record(z.string(), z.unknown()))
});
const providerPayloadSchema = z.object({
  $$_actionId: identifier,
  $$_tableName: tableName,
  $$_raUserId: text.nullable(),
  $$_triggeredBy: outputSchema.shape.actorKind.optional(),
  $$_visitorId: outputSchema.shape.visitorId.optional(),
  $$_date: outputSchema.shape.occurredAt,
  primaryKeys: outputSchema.shape.primaryKeys
});
const eventSchema = outputSchema.extend({ operation: operationSchema, eventId: text });
type Target = z.infer<typeof targetSchema>;

const targetId = (target: Target) =>
  JSON.stringify([target.instance, target.connectionId, target.tableName, target.operation]);
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const eligible = (entry: z.infer<typeof connectionSchema>) =>
  entry.accessLevel === 'edit' &&
  !entry.connection.masterEncryption &&
  !entry.connection.isFrozen &&
  !entry.connection.isTestConnection;
const ruleIdSchema = z.object({ id: identifier });
const connections = async (client: RocketadminClient) =>
  parseWithServiceError(
    connectionResultSchema,
    await client.listConnections(),
    'Invalid Rocketadmin connection inventory.'
  ).connections;
const skippedPermission = (error: unknown) =>
  [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);

export const rowActions = triggerGroup(spec, {
  key: 'row_actions',
  name: 'Rocketadmin Row Actions',
  description: 'Receive add, update, and delete action notifications for Rocketadmin tables.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const cursor =
          ctx.input.pageToken == null
            ? null
            : parseWithServiceError(
                cursorSchema,
                ctx.input.pageToken,
                'Invalid Rocketadmin discovery cursor.'
              );
        if (!hasRocketadminSession(ctx.auth)) return { targets: [], nextPageToken: null };
        const client = createRocketadminClient(ctx.auth, ctx.config);
        const scoped = new Map(
          (await connections(client))
            .filter(eligible)
            .map(entry => [entry.connection.id, entry.connection])
        );
        const ids = [...scoped.keys()]
          .sort()
          .filter(id => !cursor || id >= cursor.connectionId);
        const id = ids[0];
        if (!id) return { targets: [], nextPageToken: null };

        let allTables: string[] = [];
        try {
          const listed = await client.listTables(id);
          allTables = [
            ...new Set(
              listed
                .filter(table => table.isView !== true)
                .map(table =>
                  parseWithServiceError(
                    tableName,
                    table.tableName,
                    'Invalid Rocketadmin table name.'
                  )
                )
            )
          ].sort();
        } catch (error) {
          if (!skippedPermission(error)) throw error;
        }
        const lastTable = cursor?.connectionId === id ? cursor.lastTable : null;
        const remaining = allTables.filter(table => lastTable === null || table > lastTable);
        const batch = remaining.slice(0, 25);
        const targets = batch.flatMap(table =>
          operations.map(([operation, , name]) => {
            const target = {
              instance: client.baseUrl,
              connectionId: id,
              tableName: table,
              operation
            };
            return {
              webhookTargetIdentifier: targetId(target),
              webhookTargetPayload: target,
              name: `${scoped.get(id)?.title ?? id} / ${table} / ${name}`,
              metadata: { connectionId: id, tableName: table, operation },
              targetOwnership: 'multi_user' as const
            };
          })
        );
        const pages = (cursor?.pages ?? 0) + 1;
        const nextId = ids[1];
        const endOfBatch = batch.at(-1);
        const next =
          endOfBatch !== undefined && remaining.length > batch.length
            ? { connectionId: id, lastTable: endOfBatch, pages }
            : nextId
              ? { connectionId: nextId, lastTable: null, pages }
              : null;
        if (next && pages >= 50) {
          ctx.warn('rocketadmin_row_action_discovery_limit');
          return { targets, nextPageToken: null, isPartial: true };
        }
        return { targets, nextPageToken: next };
      },
      webhookRegister: async ctx => {
        const target = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Rocketadmin row action target.'
        );
        const client = createRocketadminClient(ctx.auth, ctx.config);
        if (
          !hasRocketadminSession(ctx.auth) ||
          target.instance !== client.baseUrl ||
          targetId(target) !== ctx.input.webhookTargetIdentifier
        ) {
          throw createApiServiceError(
            'The Rocketadmin row action target does not match this session or instance.'
          );
        }
        const current = parseWithServiceError(
          connectionSchema,
          await client.getConnection(target.connectionId),
          'Invalid Rocketadmin connection.'
        );
        const signingKey = current.connection.signing_key;
        if (
          !eligible(current) ||
          current.connection.id !== target.connectionId ||
          !signingKey
        ) {
          throw createApiServiceError(
            'Rocketadmin row actions require edit access and a signing key on an unlocked database connection.'
          );
        }
        const url = URL.canParse(ctx.input.webhookUrl) ? new URL(ctx.input.webhookUrl) : null;
        if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) {
          throw createApiServiceError(
            'Rocketadmin row actions require a valid HTTPS callback URL.'
          );
        }
        // A separate rule per operation gives the signed action ID exactly one meaning.
        const title = `Row notifications ${target.operation} ${sha(url.href).slice(0, 24)}`;
        const matchesRule = (value: unknown) => {
          const result = ruleSchema.safeParse(value);
          const rule = result.data;
          return rule &&
            rule.table_name === target.tableName &&
            rule.title === title &&
            rule.table_actions[0].url === url.href &&
            rule.events[0].event === target.operation
            ? rule
            : null;
        };
        const previous = (
          await client.listActionRules(target.connectionId, target.tableName)
        ).find(value => matchesRule(value));
        let rule = previous ? matchesRule(previous) : null;
        if (!rule) {
          const created = await client.createActionRule(target.connectionId, {
            title,
            table_name: target.tableName,
            table_actions: [{ method: 'URL', url: url.href }],
            events: [
              {
                event: target.operation,
                type: 'single',
                title,
                require_confirmation: false
              }
            ]
          });
          rule = matchesRule(created);
          if (!rule) {
            const recoverable = ruleIdSchema.safeParse(created);
            if (recoverable.success)
              await client.deleteActionRule(target.connectionId, recoverable.data.id);
            throw createApiServiceError(
              'Rocketadmin did not confirm the requested row action rule.'
            );
          }
        }
        return {
          webhookRegistrationIdentifier: rule.id,
          webhookRegistrationPayload: {
            ...target,
            ruleId: rule.id,
            actionId: rule.table_actions[0].id,
            signingKey
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          savedSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Rocketadmin row action.'
        );
        const client = createRocketadminClient(ctx.auth, ctx.config);
        if (!hasRocketadminSession(ctx.auth) || client.baseUrl !== saved.instance) {
          throw createApiServiceError(
            'The saved Rocketadmin row action belongs to another instance or needs a session.'
          );
        }
        const entry = (await connections(client)).find(
          item => item.connection.id === saved.connectionId
        );
        if (entry?.accessLevel !== 'edit') {
          throw createApiServiceError(
            'Rocketadmin edit access is required to remove the saved row action.'
          );
        }
        const absent = async () => {
          const rules = await client.listActionRules(saved.connectionId, saved.tableName);
          return rules.every(
            rule =>
              parseWithServiceError(ruleIdSchema, rule, 'Invalid Rocketadmin action rule.')
                .id !== saved.ruleId
          );
        };
        try {
          const deleted = ruleIdSchema.safeParse(
            await client.deleteActionRule(saved.connectionId, saved.ruleId)
          );
          if (deleted.data?.id !== saved.ruleId && !(await absent())) {
            throw createApiServiceError(
              'Rocketadmin did not confirm removal of the row action.'
            );
          }
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || !(await absent())) throw error;
        }
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `rocketadmin_row_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const request = ctx.input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('Rocketadmin-Signature');
      if (!signature || !/^[a-f0-9]{64}$/.test(signature))
        return skip('signature_invalid', 401);
      const raw = new Uint8Array(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.signingKey,
          payload: raw,
          digest: 'hex',
          signature
        })
      ) {
        return skip('signature_invalid', 401);
      }
      let decoded: unknown;
      try {
        decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const payload = providerPayloadSchema.safeParse(decoded);
      if (!payload.success) return skip('event_invalid', 400);
      const event = payload.data;
      if (
        event.$$_actionId !== saved.data.actionId ||
        event.$$_tableName !== saved.data.tableName
      ) {
        return skip('identity_mismatch', 403);
      }
      const age = Date.now() - Date.parse(event.$$_date);
      if (!Number.isFinite(age) || Math.abs(age) > 300_000)
        return skip('timestamp_outside_window', 401);
      const eventId = `${saved.data.actionId}:${sha(raw)}`;
      return {
        events: [
          {
            idempotencyKey: eventId,
            matchers: [],
            payload: {
              eventId,
              operation: saved.data.operation,
              connectionId: saved.data.connectionId,
              tableName: saved.data.tableName,
              actionId: saved.data.actionId,
              occurredAt: event.$$_date,
              actorId: event.$$_raUserId,
              actorKind: event.$$_triggeredBy ?? null,
              visitorId: event.$$_visitorId ?? null,
              primaryKeys: event.primaryKeys
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  // Automatic registrations route by saved target subscription.
  .routingMatchers(async () => [])
  .build();

export const rowActionTriggers = operations.map(([operation, key, name, type]) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `${name} notification; does not confirm the database write succeeded.`
  })
    .triggerGroup(rowActions)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['connectionId', 'tableName', 'actionId'])
    .matches(payload => {
      const parsed = eventSchema.safeParse(payload);
      return parsed.success && parsed.data.operation === operation;
    })
    .map(async ctx => ({ type, id: ctx.input.eventId, output: outputSchema.parse(ctx.input) }))
    .build()
);
