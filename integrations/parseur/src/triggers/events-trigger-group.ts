import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client, documentReferencePattern } from '../lib/client';
import { spec } from '../spec';

export let eventNames = {
  'document.processed': 'Document processed',
  'document.processed.flattened': 'Document processed (flattened)',
  'document.template_needed': 'Process failed',
  'document.export_failed': 'Export failed',
  'table.processed': 'Table items processed'
} as const;

let eventTypes = z.enum([
  'document.processed',
  'document.processed.flattened',
  'document.template_needed',
  'document.export_failed',
  'table.processed'
]);
let id = z.number().int().positive();
let fieldId = z.string().regex(/^PF[0-9]+$/);
let identity = z.object({ id, account_uuid: z.string().min(1) });
let mailboxSummary = identity.extend({
  name: z.string(),
  table_set: z.array(
    z.union([
      z.object({ id: z.string(), name: z.string() }),
      z.string().transform(id => ({ id, name: id }))
    ])
  )
});
let mailboxFields = identity.extend({
  parser_object_set: z.array(z.object({ id: z.string(), format: z.string() }))
});
let targetFields = z.object({
  accountId: z.string().min(1),
  mailboxId: id,
  eventType: eventTypes,
  tableFieldId: fieldId.nullable()
});
let isWellScoped = (value: z.infer<typeof targetFields>) =>
  (value.eventType === 'table.processed') === (value.tableFieldId !== null);
let targetSchema = targetFields.refine(isWellScoped);
let httpsUrl = z.string().refine(value => {
  if (!URL.canParse(value) || /[{}]/.test(value)) return false;
  let url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
});
let secretSchema = z.string().regex(/^[a-f0-9]{64}$/);
let registration = targetFields
  .extend({ hookId: id, webhookUrl: httpsUrl, secret: secretSchema })
  .refine(isWellScoped);
let hook = z.object({
  id,
  event: eventTypes,
  target: z.string(),
  category: z.literal('CUSTOM'),
  headers: z.record(z.string(), z.string()).nullish(),
  parser_field_set: z.array(z.string()).optional()
});
let hookEntries = z.array(z.object({ id }).passthrough());
let activeHooks = identity.extend({ webhook_set: hookEntries });
let allHooks = activeHooks.extend({
  available_webhook_set: hookEntries
});
let maxPages = 10;
let pageSize = 50;
let pageNumber = z.number().int().min(1).max(maxPages);
let identityPage = z.object({
  current: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  results: z.array(identity)
});
let pageResponse = identityPage.extend({ results: z.array(mailboxSummary) });
let authHeader = 'X-Parseur-Authorization';
let documentReference = z.string().regex(documentReferencePattern);
let objectPayload = z.record(z.string(), z.unknown());
let arrayPayload = z.array(objectPayload);
let dataSchema = z.union([objectPayload, arrayPayload]);

export let outputSchema = z.object({
  eventType: eventTypes,
  mailboxId: id,
  documentReference,
  tableFieldId: fieldId.nullable(),
  data: dataSchema
});
export let eventSchema = outputSchema.extend({ eventId: z.string().min(1) });
let eventKey = (event: Omit<z.infer<typeof outputSchema>, 'data'>) =>
  `${event.eventType}:${event.mailboxId}:${event.tableFieldId ?? '-'}:${event.documentReference}`;

let targetKey = (target: z.infer<typeof targetFields>) =>
  JSON.stringify([target.accountId, target.mailboxId, target.eventType, target.tableFieldId]);

let configurationError = (message: string) =>
  createApiServiceError(message, { reason: 'parseur_webhook_configuration_mismatch' });

let checkMailbox = (
  mailbox: z.infer<typeof identity>,
  target: z.infer<typeof targetFields>
) => {
  if (mailbox.id !== target.mailboxId || mailbox.account_uuid !== target.accountId)
    throw configurationError('The Parseur mailbox does not match the saved target.');
};

let matchesHook = (
  input: unknown,
  saved: z.infer<typeof registration>,
  requireHeader = false
) => {
  let parsed = hook.safeParse(input);
  if (!parsed.success) return false;
  let value = parsed.data;
  let headers = Object.entries(value.headers ?? {}).filter(
    ([name]) => name.toLowerCase() === authHeader.toLowerCase()
  );
  let fields = value.parser_field_set ?? [];
  return (
    value.id === saved.hookId &&
    value.event === saved.eventType &&
    value.target === saved.webhookUrl &&
    (saved.tableFieldId === null
      ? fields.length === 0
      : fields.length === 1 && fields[0] === saved.tableFieldId) &&
    ((!requireHeader && value.headers === undefined) ||
      (headers.length === 1 && timingSafeStringEqual(saved.secret, headers[0]?.[1])))
  );
};

export let mailboxEvents = triggerGroup(spec, {
  key: 'mailbox_events',
  name: 'Mailbox events',
  description: 'Receive document processing, table, and export events from Parseur mailboxes.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        let page =
          ctx.input.pageToken === null
            ? 1
            : parseWithServiceError(
                pageNumber,
                ctx.input.pageToken,
                'Invalid Parseur page token.'
              );
        let mailboxPage = parseWithServiceError(
          pageResponse,
          await new Client(ctx.auth).listMailboxes({ page, pageSize }),
          'Invalid Parseur mailbox list.'
        );
        if (mailboxPage.total > 0 && mailboxPage.current !== page)
          throw configurationError('Parseur returned an unexpected mailbox page.');
        let targets = new Map<
          string,
          {
            webhookTargetIdentifier: string;
            name: string;
            metadata: Record<string, unknown>;
            webhookTargetPayload: z.infer<typeof targetFields>;
            targetOwnership: 'multi_user';
          }
        >();
        for (let mailbox of mailboxPage.results) {
          let tables = mailbox.table_set.filter(table => fieldId.safeParse(table.id).success);
          let add = (
            eventType: z.infer<typeof eventTypes>,
            table?: (typeof tables)[number]
          ) => {
            let target = {
              accountId: mailbox.account_uuid,
              mailboxId: mailbox.id,
              eventType,
              tableFieldId: table?.id ?? null
            };
            let key = targetKey(target);
            targets.set(key, {
              webhookTargetIdentifier: key,
              name: `${mailbox.name} — ${eventNames[eventType]}${table ? `: ${table.name}` : ''}`,
              metadata: {
                mailboxId: mailbox.id,
                eventType,
                tableFieldId: target.tableFieldId
              },
              webhookTargetPayload: target,
              targetOwnership: 'multi_user'
            });
          };
          add('document.processed');
          add('document.template_needed');
          add('document.export_failed');
          if (tables.length > 0) add('document.processed.flattened');
          for (let table of tables) add('table.processed', table);
        }
        let hasMore = page < mailboxPage.total;
        if (hasMore && page === maxPages) {
          ctx.warn({
            message: 'Parseur mailbox discovery reached the page limit.',
            data: { reason: 'parseur_mailbox_discovery_limit' }
          });
          return { targets: [...targets.values()], nextPageToken: null, isPartial: true };
        }
        return { targets: [...targets.values()], nextPageToken: hasMore ? page + 1 : null };
      },
      webhookRegister: async ctx => {
        let target = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Parseur webhook target.'
        );
        let webhookUrl = parseWithServiceError(
          httpsUrl,
          ctx.input.webhookUrl,
          'Parseur requires a fixed HTTPS callback URL without credentials.'
        );
        if (targetKey(target) !== ctx.input.webhookTargetIdentifier)
          throw configurationError('The Parseur webhook target identifier does not match.');
        let client = new Client(ctx.auth);
        let current = await client.getMailbox(target.mailboxId);
        checkMailbox(
          parseWithServiceError(identity, current, 'Invalid Parseur mailbox.'),
          target
        );
        if (target.tableFieldId || target.eventType === 'document.processed.flattened') {
          let mailbox = parseWithServiceError(
            mailboxFields,
            current,
            'Invalid Parseur mailbox fields.'
          );
          if (
            !mailbox.parser_object_set.some(
              field =>
                field.format === 'TABLE' &&
                (!target.tableFieldId || field.id === target.tableFieldId)
            )
          )
            throw configurationError('The target table field is no longer available.');
        }

        let secret = randomBytes(32).toString('hex');
        let hookId: number | undefined;
        try {
          let created = await client.createWebhook({
            event: target.eventType,
            target: webhookUrl,
            category: 'CUSTOM',
            name: 'Mailbox event notification',
            headers: { [authHeader]: secret },
            // The official SDK binds document events with parser and table events
            // with parser_field. The public OpenAPI's shared response schema omits both.
            ...(target.tableFieldId
              ? { parserField: target.tableFieldId }
              : { parserId: target.mailboxId })
          });
          hookId = parseWithServiceError(
            id,
            created?.id,
            'Parseur did not return a webhook ID.'
          );
          let saved = { ...target, hookId, webhookUrl, secret };
          if (!matchesHook(created, saved, true))
            throw configurationError('Parseur created a webhook with unexpected settings.');
          let enabled = parseWithServiceError(
            activeHooks,
            await client.enableWebhook(target.mailboxId, hookId),
            'Invalid Parseur webhook activation response.'
          );
          checkMailbox(enabled, target);
          if (!enabled.webhook_set.some(candidate => matchesHook(candidate, saved)))
            throw configurationError(
              'Parseur did not enable the expected webhook on the mailbox.'
            );
          return {
            webhookRegistrationIdentifier: String(hookId),
            webhookRegistrationPayload: saved
          };
        } catch (error) {
          if (hookId !== undefined) {
            await client.deleteWebhook(hookId);
          } else {
            // A timed-out or malformed create can still leave an account-wide hook.
            // Only remove a hook that proves it belongs to this registration attempt.
            let status = getUpstreamErrorStatus(error);
            if (status === undefined || status === 408 || status >= 500) {
              let mailbox = parseWithServiceError(
                allHooks,
                await client.getMailbox(target.mailboxId),
                'Could not reconcile an unconfirmed Parseur webhook creation.'
              );
              checkMailbox(mailbox, target);
              let owned = new Set(
                [...mailbox.webhook_set, ...mailbox.available_webhook_set]
                  .filter(candidate =>
                    matchesHook(
                      candidate,
                      { ...target, hookId: candidate.id, webhookUrl, secret },
                      true
                    )
                  )
                  .map(candidate => candidate.id)
              );
              for (let candidateId of owned) await client.deleteWebhook(candidateId);
            }
          }
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        let saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Parseur webhook registration.'
        );
        let client = new Client(ctx.auth);
        let verifiedAccount = false;
        let verifyCandidate = (candidate: unknown, requireHeader = false) => {
          if (!matchesHook(candidate, saved, requireHeader))
            throw configurationError('The saved Parseur webhook no longer matches.');
        };
        let verifyVisibleAccount = async () => {
          for (let page = 1; page <= maxPages; page++) {
            let result = parseWithServiceError(
              identityPage,
              await client.listMailboxes({ page, pageSize }),
              'Invalid Parseur mailbox list while confirming webhook removal.'
            );
            if (result.total > 0 && result.current !== page)
              throw configurationError('Parseur returned an unexpected mailbox page.');
            if (result.results.some(mailbox => mailbox.account_uuid === saved.accountId))
              return true;
            if (page >= result.total) break;
          }
          return false;
        };
        let findOwnedHook = async () => {
          try {
            let mailbox = parseWithServiceError(
              allHooks,
              await client.getMailbox(saved.mailboxId),
              'Invalid Parseur mailbox webhook list.'
            );
            checkMailbox(mailbox, saved);
            verifiedAccount = true;
            let found = [...mailbox.webhook_set, ...mailbox.available_webhook_set].filter(
              candidate => candidate.id === saved.hookId
            );
            for (let candidate of found) verifyCandidate(candidate);
            return found.length > 0;
          } catch (error) {
            let status = getUpstreamErrorStatus(error);
            if (status !== 403 && status !== 404) throw error;
          }

          // Account-level reads are documented in the official Parseur SDK. They
          // can outlive the source mailbox. Require the exact secret on this path.
          try {
            verifyCandidate(await client.getWebhook(saved.hookId), true);
            verifiedAccount = true;
            return true;
          } catch (error) {
            if (getUpstreamErrorStatus(error) !== 404) throw error;
          }
          let found = parseWithServiceError(
            hookEntries,
            await client.listWebhooks(),
            'Invalid Parseur account webhook list.'
          ).filter(candidate => candidate.id === saved.hookId);
          for (let candidate of found) verifyCandidate(candidate, true);
          if (found.length > 0) {
            verifiedAccount = true;
            return true;
          }
          if (!verifiedAccount && !(await verifyVisibleAccount()))
            throw configurationError(
              'Could not confirm webhook removal in the saved Parseur account.'
            );
          return false;
        };
        if (!(await findOwnedHook())) return;
        try {
          await client.deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || (await findOwnedHook())) throw error;
        }
      }
    },
    process: async ctx => {
      let reject = (reason: string, status: number, headers?: Record<string, string>) => {
        let code = `parseur_webhook_${reason}`;
        ctx.warn({ message: 'Rejected Parseur webhook delivery.', data: { reason: code } });
        return skipWebhook(code, { status, headers });
      };
      let saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      let request = ctx.input.request;
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      // Parseur supports a configured HTTPS auth header but has no signature or timestamp.
      // It identifies the hook. Authenticated expansion verifies the document's mailbox.
      let received = secretSchema.safeParse(request.headers.get(authHeader));
      if (!received.success || !timingSafeStringEqual(saved.data.secret, received.data))
        return reject('authorization_invalid', 401);
      let reference = documentReference.safeParse(
        request.headers.get('X-Parseur-Document-Id')
      );
      if (!reference.success) return reject('document_id_invalid', 400);
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', 400);
      }
      let { mailboxId, eventType, tableFieldId } = saved.data;
      let data =
        eventType === 'table.processed'
          ? arrayPayload.safeParse(raw)
          : eventType === 'document.processed.flattened'
            ? dataSchema.safeParse(raw)
            : objectPayload.safeParse(raw);
      if (!data.success) return reject('payload_invalid', 400);
      // The provider defines DocumentID metadata on document payloads. Table
      // rows are arbitrary user columns and must not be interpreted as metadata.
      if (eventType !== 'table.processed') {
        for (let record of Array.isArray(data.data) ? data.data : [data.data]) {
          if (record.DocumentID !== undefined && record.DocumentID !== reference.data)
            return reject('document_id_mismatch', 403);
        }
      }
      let output = { eventType, mailboxId, documentReference: reference.data, tableFieldId };
      let eventId = eventKey(output);
      return {
        events: [
          {
            payload: { ...output, data: data.data, eventId },
            matchers: [],
            idempotencyKey: eventId
          }
        ],
        response: { status: 200, body: '' }
      };
    },
    expandWebhook: async ctx => {
      let saved = parseWithServiceError(
        registration,
        ctx.input.webhookRegistrationPayload,
        'Invalid saved Parseur webhook registration.'
      );
      let payload = parseWithServiceError(
        eventSchema,
        ctx.input.payload,
        'Invalid Parseur delivery.'
      );
      if (
        payload.mailboxId !== saved.mailboxId ||
        payload.eventType !== saved.eventType ||
        payload.tableFieldId !== saved.tableFieldId ||
        payload.eventId !== eventKey(payload)
      )
        throw configurationError('The Parseur delivery does not match the saved target.');
      let owner = parseWithServiceError(
        id,
        await new Client(ctx.auth).getDocumentMailbox(payload.documentReference),
        'Parseur did not return the document mailbox ID.'
      );
      if (owner !== saved.mailboxId) {
        ctx.warn({
          message: 'Ignored Parseur delivery for a different mailbox.',
          data: { reason: 'parseur_webhook_mailbox_id_mismatch' }
        });
        return { events: [] };
      }
      return { events: [{ payload, idempotencyKey: payload.eventId }] };
    }
  })
  // Automatic webhook delivery is routed through saved target subscriptions.
  .routingMatchers(async () => [])
  .build();
