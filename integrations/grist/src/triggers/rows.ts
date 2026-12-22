import { createHash, randomBytes } from 'node:crypto';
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
import { GristClient } from '../lib/client';
import { spec } from '../spec';

let DOCUMENTS_PER_PAGE = 20;
let MAX_DOCUMENTS = 200;
let kinds = ['added', 'updated'] as const;

let eventSchema = z.object({
  kind: z.enum(kinds),
  documentId: z.string(),
  tableId: z.string(),
  row: z.looseObject({ id: z.number().int() })
});

let targetSchema = z.object({
  serverUrl: z.string().min(1),
  documentId: z.string().min(1),
  tableId: z.string().min(1)
});

let savedSchema = targetSchema.extend({
  addedId: z.string().min(1),
  addedSecret: z.string().min(1),
  updatedId: z.string().min(1),
  updatedSecret: z.string().min(1)
});

let targetIdentifier = (target: z.infer<typeof targetSchema>) =>
  `grist:${target.serverUrl}:${target.documentId}:${target.tableId}`;

let isInaccessible = (error: unknown) =>
  [403, 404].includes(getUpstreamErrorStatus(error) ?? 0);

let listOwnedDocuments = async (client: GristClient) => {
  let documents = new Map<string, string>();
  for (let org of await client.listOrgs()) {
    let workspaces: Record<string, any>[];
    try {
      workspaces = await client.listWorkspaces(org.id);
    } catch (error) {
      if (isInaccessible(error)) continue;
      throw error;
    }
    for (let workspace of workspaces) {
      for (let doc of workspace.docs ?? []) {
        if (doc.access && doc.access !== 'owners') continue;
        documents.set(String(doc.id), String(doc.name ?? doc.id));
      }
    }
  }
  return [...documents].sort(([a], [b]) => a.localeCompare(b));
};

export let rowEvents = triggerGroup(spec, {
  key: 'row_events',
  name: 'Row Events',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        let token = ctx.input.pageToken;
        if (token !== null && !/^\d{1,4}$/.test(token)) {
          throw createApiServiceError('Unexpected Grist page token.');
        }
        let offset = Number(token ?? 0);
        let client = new GristClient(ctx.auth);
        let documents = await listOwnedDocuments(client);
        let end = Math.min(offset + DOCUMENTS_PER_PAGE, MAX_DOCUMENTS);
        let targets = [];
        for (let [documentId, documentName] of documents.slice(offset, end)) {
          let tables: Record<string, any>[];
          try {
            tables = (await client.listTables(documentId)).tables ?? [];
          } catch (error) {
            if (isInaccessible(error)) continue;
            throw error;
          }
          for (let table of tables) {
            let tableId = String(table.id);
            if (tableId.startsWith('GristHidden') || tableId.includes('_summary')) continue;
            let target = { serverUrl: ctx.auth.serverUrl, documentId, tableId };
            targets.push({
              name: `${documentName} / ${tableId}`,
              webhookTargetIdentifier: targetIdentifier(target),
              webhookTargetPayload: target,
              metadata: { documentId, tableId },
              targetOwnership: 'multi_user' as const
            });
          }
        }
        let capped = end >= MAX_DOCUMENTS && documents.length > MAX_DOCUMENTS;
        if (capped) ctx.warn('grist_document_limit_reached');
        return {
          targets,
          nextPageToken: end < Math.min(documents.length, MAX_DOCUMENTS) ? String(end) : null,
          ...(capped ? { isPartial: true } : {})
        };
      },
      webhookRegister: async ctx => {
        let target = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Grist webhook target.'
        );
        if (
          ctx.input.webhookTargetIdentifier !== targetIdentifier(target) ||
          target.serverUrl !== ctx.auth.serverUrl ||
          !ctx.input.webhookUrl.startsWith('https://')
        ) {
          throw createApiServiceError('Invalid Grist webhook target or URL.');
        }
        let client = new GristClient(ctx.auth);
        let secrets = kinds.map(() => `Bearer ${randomBytes(32).toString('hex')}`);
        let response = await client.createWebhooks(
          target.documentId,
          kinds.map((kind, index) => ({
            fields: {
              name: `Row ${kind}`,
              url: ctx.input.webhookUrl,
              authorization: secrets[index],
              enabled: true,
              tableId: target.tableId,
              eventTypes: [kind === 'added' ? 'add' : 'update']
            }
          }))
        );
        let ids: string[] = (response.webhooks ?? []).map((hook: any) => String(hook.id));
        let [addedId, updatedId] = ids;
        if (!addedId || !updatedId) {
          for (let id of ids) await client.deleteWebhook(target.documentId, id);
          throw createApiServiceError('Grist did not create the requested webhooks.');
        }
        return {
          webhookRegistrationIdentifier: `${addedId},${updatedId}`,
          webhookRegistrationPayload: {
            ...target,
            addedId,
            addedSecret: secrets[0],
            updatedId,
            updatedSecret: secrets[1]
          }
        };
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          savedSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Grist webhook registration.'
        );
        if (saved.serverUrl !== ctx.auth.serverUrl) {
          throw createApiServiceError('The connected Grist server changed.');
        }
        let client = new GristClient(ctx.auth);
        let existing: string[];
        try {
          let response = await client.listWebhooks(saved.documentId);
          existing = (response.webhooks ?? []).map((hook: any) => String(hook.id));
        } catch (error) {
          if (getUpstreamErrorStatus(error) === 404) return;
          throw error;
        }
        for (let id of [saved.addedId, saved.updatedId]) {
          if (existing.includes(id)) await client.deleteWebhook(saved.documentId, id);
        }
      }
    },
    process: async ctx => {
      let saved = savedSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skipWebhook('grist_registration_invalid', { status: 500 });
      let request = ctx.input.request;
      if (request.method !== 'POST') {
        return skipWebhook('grist_method_invalid', { status: 405 });
      }
      let authorization = request.headers.get('authorization');
      let kind = kinds.find(candidate =>
        timingSafeStringEqual(saved.data[`${candidate}Secret`], authorization)
      );
      if (!kind) return skipWebhook('grist_authorization_invalid', { status: 401 });
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return skipWebhook('grist_body_invalid', { status: 400 });
      }
      if (!Array.isArray(body)) return skipWebhook('grist_body_invalid', { status: 400 });
      let { documentId, tableId } = saved.data;
      // Grist sends no delivery ID, and a row may change back to earlier values. The time bucket
      // drops quick redeliveries without dropping those later changes.
      let minute = Math.floor(Date.now() / 60_000);
      return {
        events: body.flatMap(entry => {
          let payload = eventSchema.safeParse({ kind, documentId, tableId, row: entry });
          if (!payload.success) return [];
          let digest = createHash('sha256').update(JSON.stringify(entry)).digest('hex');
          return [
            {
              payload: payload.data,
              idempotencyKey: `${documentId}:${tableId}:${kind}:${payload.data.row.id}:${digest}:${minute}`,
              matchers: []
            }
          ];
        }),
        response: { status: 200 }
      };
    }
  })
  // Automatic webhooks route by target subscription.
  .routingMatchers(async () => [])
  .build();

export let rowTriggers = kinds.map(kind =>
  SlateTrigger.create(spec, {
    key: `row_${kind}`,
    name: kind === 'added' ? 'Row Added' : 'Row Updated',
    description:
      kind === 'added'
        ? 'Fires when a row is added to a table in a document you own.'
        : 'Fires when a row is edited in a table in a document you own.'
  })
    .triggerGroup(rowEvents)
    .input(eventSchema)
    .output(
      z.object({
        documentId: z.string(),
        tableId: z.string(),
        rowId: z.number(),
        fields: z.record(z.string(), z.unknown()).describe('Column values keyed by column ID')
      })
    )
    .matches(payload => eventSchema.safeParse(payload).data?.kind === kind)
    .map(async ({ input }) => {
      let { id, manualSort, ...fields } = input.row;
      return {
        type: `row.${kind}`,
        id: `${input.documentId}:${input.tableId}:${id}`,
        output: { documentId: input.documentId, tableId: input.tableId, rowId: id, fields }
      };
    })
    .build()
);
