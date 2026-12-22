import { createHash } from 'node:crypto';
import {
  assertNewPageToken,
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const PAGE_SIZE = 100;
const PAGE_BUDGET = 10;
const OVERLAP_MS = 60 * 60 * 1000;
const id = z.string().regex(/^[A-Za-z0-9_:-]{1,256}$/);
const date = z.iso.datetime({ offset: true, local: true });
// Timestamps without an offset are UTC.
const epoch = (value: string) =>
  Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`);
const selectionSchema = z.object({
  docsetId: id.describe('DocSet to watch. Call list_docsets to discover DocSet IDs.')
});
const identitySchema = z.object({ account_id: id, docset_id: id });
const docsetSchema = identitySchema.extend({ name: z.string(), created_at: date });
const documentSchema = docsetSchema.extend({
  doc_id: id,
  size: z.number().int().nonnegative(),
  content_type: z.string()
});
const docsetPage = z.union([
  z.array(docsetSchema),
  z.object({
    items: z.array(docsetSchema).optional(),
    docsets: z.array(docsetSchema).optional(),
    next_page_token: z.string().min(1).nullish()
  })
]);
const documentPage = z.union([
  z.array(documentSchema),
  z.object({
    items: z.array(documentSchema).optional(),
    documents: z.array(documentSchema).optional(),
    next_page_token: z.string().min(1).nullish()
  })
]);
const stateSchema = z.object({
  scope: z.string(),
  start: z.number().int().nonnegative(),
  checked: z.number().int().nonnegative(),
  seen: z.array(seenEntrySchema),
  scan: z
    .object({ until: z.number().int().nonnegative(), pageToken: z.string().min(1).nullable() })
    .nullish()
});
const docsetEvent = z.object({
  accountId: id,
  docsetId: id,
  name: z.string(),
  createdAt: date
});
const documentEvent = docsetEvent.extend({
  documentId: id,
  sizeBytes: z.number().int().nonnegative(),
  contentType: z.string()
});
type DocsetEvent = z.infer<typeof docsetEvent>;
type DocumentEvent = z.infer<typeof documentEvent>;
const docsetEventId = (row: DocsetEvent) => JSON.stringify([row.accountId, row.docsetId]);
const documentEventId = (row: DocumentEvent) =>
  JSON.stringify([row.accountId, row.docsetId, row.documentId]);

export let accountScope = (ctx: { auth: { token: string }; config: { baseUrl: string } }) =>
  createHash('sha256')
    .update(JSON.stringify([ctx.config.baseUrl.replace(/\/+$/, ''), ctx.auth.token]))
    .digest('hex');
export let clientFor = (ctx: { auth: { token: string }; config: { baseUrl: string } }) =>
  new Client({ token: ctx.auth.token, baseUrl: ctx.config.baseUrl });
const routingMatchers = async (ctx: Parameters<typeof accountScope>[0]) => [
  { accountKey: accountScope(ctx) }
];

async function observe<T extends DocsetEvent>(
  scope: string,
  savedState: unknown,
  list: (pageToken?: string) => AsyncGenerator<T, string | null, void>,
  eventId: (row: T) => string,
  warn: (warning: { reason: string; message: string }) => void
) {
  let now = Date.now();
  let state =
    savedState == null
      ? null
      : parseWithServiceError(stateSchema, savedState, 'Invalid Aryn storage checkpoint.');
  if (!state || state.scope !== scope) {
    return { events: [], updatedState: { scope, start: now, checked: now, seen: [] } };
  }
  let cutoff = Math.max(state.start, state.checked - OVERLAP_MS);
  let until = state.scan?.until ?? now;
  if (until <= state.checked) return { events: [] };
  let seen = new Map(state.seen.map(entry => [entry.key, entry]));
  let events: { payload: T; idempotencyKey: string }[] = [];
  let resumed = state.scan?.pageToken ?? undefined;
  let pages = list(resumed);
  let result: Awaited<ReturnType<typeof pages.next>>;
  try {
    result = await pages.next();
  } catch (error) {
    let status = getUpstreamErrorStatus(error);
    if (!resumed || (status !== 400 && status !== 422)) throw error;
    warn({
      reason: 'aryn_storage_cursor_rejected',
      message: 'Aryn rejected a saved page token; the same scan will restart.'
    });
    return { events: [], updatedState: { ...state, scan: { until, pageToken: null } } };
  }
  for (; !result.done; result = await pages.next()) {
    let row = result.value;
    let key = eventId(row);
    let at = epoch(row.createdAt);
    if (at < cutoff || at >= until) continue;
    if (!seen.has(key)) events.push({ payload: row, idempotencyKey: key });
    seen.set(key, { key, at });
  }
  let pageToken = result.value;
  return {
    events: events.sort((a, b) => epoch(a.payload.createdAt) - epoch(b.payload.createdAt)),
    updatedState: {
      ...state,
      checked: pageToken ? state.checked : until,
      seen: [...seen.values()].filter(entry => pageToken || entry.at >= until - OVERLAP_MS),
      scan: pageToken ? { until, pageToken } : null
    }
  };
}

const mapDocset = (row: z.infer<typeof docsetSchema>) => ({
  accountId: row.account_id,
  docsetId: row.docset_id,
  name: row.name,
  createdAt: row.created_at
});

async function* listDocsets(
  client: Client,
  pageToken?: string
): AsyncGenerator<DocsetEvent, string | null, void> {
  let tokens = new Set(pageToken ? [pageToken] : []);
  for (let pageNumber = 0; pageNumber < PAGE_BUDGET; pageNumber++) {
    let page = parseWithServiceError(
      docsetPage,
      await client.listDocsets({ pageSize: PAGE_SIZE, pageToken }),
      'Aryn returned an invalid DocSet list.'
    );
    let rows = Array.isArray(page) ? page : (page.items ?? page.docsets);
    if (!rows) throw createApiServiceError('Aryn omitted the DocSet list.');
    for (let row of rows) yield mapDocset(row);
    let next = Array.isArray(page) ? null : page.next_page_token;
    if (!next) return null;
    assertNewPageToken(tokens, next, () =>
      createApiServiceError('Aryn repeated a DocSet page token.')
    );
    pageToken = next;
  }
  return pageToken ?? null;
}

async function* listDocuments(
  client: Client,
  target: z.infer<typeof identitySchema>,
  pageToken?: string
): AsyncGenerator<DocumentEvent, string | null, void> {
  let tokens = new Set(pageToken ? [pageToken] : []);
  for (let pageNumber = 0; pageNumber < PAGE_BUDGET; pageNumber++) {
    let page = parseWithServiceError(
      documentPage,
      await client.listDocuments(target.docset_id, { pageSize: PAGE_SIZE, pageToken }),
      'Aryn returned an invalid document list.'
    );
    let rows = Array.isArray(page) ? page : (page.items ?? page.documents);
    if (!rows || (Array.isArray(page) && rows.length >= PAGE_SIZE)) {
      throw createApiServiceError('Aryn did not provide a complete document page.');
    }
    for (let row of rows) {
      if (row.docset_id !== target.docset_id || row.account_id !== target.account_id) {
        throw createApiServiceError('Aryn returned a document from a different DocSet.');
      }
      yield {
        ...mapDocset(row),
        documentId: row.doc_id,
        sizeBytes: row.size,
        contentType: row.content_type
      };
    }
    let next = Array.isArray(page) ? null : page.next_page_token;
    if (!next) return null;
    assertNewPageToken(tokens, next, () =>
      createApiServiceError('Aryn repeated a document page token.')
    );
    pageToken = next;
  }
  return pageToken ?? null;
}

export let docsetEvents = triggerGroup(spec, {
  key: 'docset_events',
  name: 'DocSet Events',
  description: 'Watch for DocSets created in the connected Aryn account.',
  eventSchema: docsetEvent
})
  .routingMatchers(routingMatchers)
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx =>
      observe(
        accountScope(ctx),
        ctx.input.state,
        token => listDocsets(clientFor(ctx), token),
        docsetEventId,
        warning => ctx.warn(warning)
      )
  })
  .build();

export let documentEvents = triggerGroup(spec, {
  key: 'document_events',
  name: 'Document Events',
  description: 'Watch for new documents in a selected Aryn DocSet.',
  selectionSchema,
  eventSchema: documentEvent
})
  .selectionOptions({
    docsetId: {
      list: async ctx => {
        let pageToken =
          ctx.input.pageToken == null
            ? undefined
            : parseWithServiceError(
                z.string().min(1),
                ctx.input.pageToken,
                'Invalid Aryn DocSet page token.'
              );
        let page = parseWithServiceError(
          docsetPage,
          await clientFor(ctx).listDocsets({ pageSize: PAGE_SIZE, pageToken }),
          'Aryn returned an invalid DocSet list.'
        );
        let rows = Array.isArray(page) ? page : (page.items ?? page.docsets);
        if (!rows) throw createApiServiceError('Aryn omitted the DocSet list.');
        let next = Array.isArray(page) ? null : (page.next_page_token ?? null);
        if (next && next === pageToken)
          throw createApiServiceError('Aryn repeated a DocSet page token.');
        let query = ctx.input.query?.trim().toLowerCase();
        return {
          options: rows
            .filter(
              row =>
                !query ||
                row.name.toLowerCase().includes(query) ||
                row.docset_id.toLowerCase().includes(query)
            )
            .map(row => ({ value: row.docset_id, label: row.name })),
          nextPageToken: next
        };
      }
    }
  })
  .routingMatchers(routingMatchers)
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { docsetId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an Aryn DocSet.'
      );
      let client = clientFor(ctx);
      let target = parseWithServiceError(
        identitySchema,
        await client.getDocset(docsetId),
        'Aryn returned an invalid DocSet identity.'
      );
      if (target.docset_id !== docsetId)
        throw createApiServiceError('Aryn returned a different DocSet.');
      let scope = JSON.stringify([accountScope(ctx), target.account_id, docsetId]);
      return observe(
        scope,
        ctx.input.state,
        token => listDocuments(client, target, token),
        documentEventId,
        warning => ctx.warn(warning)
      );
    }
  })
  .build();

export let docsetCreated = SlateTrigger.create(spec, {
  key: 'docset_created',
  name: 'DocSet Created'
})
  .triggerGroup(docsetEvents)
  .input(docsetEvent)
  .output(docsetEvent)
  .eventAttributes(['accountId', 'docsetId'])
  .matches(payload => docsetEvent.safeParse(payload).success)
  .map(async ctx => ({
    type: 'docset.created',
    id: docsetEventId(ctx.input),
    output: ctx.input
  }))
  .build();

export let documentAdded = SlateTrigger.create(spec, {
  key: 'document_added',
  name: 'Document Added'
})
  .triggerGroup(documentEvents)
  .input(documentEvent)
  .output(documentEvent)
  .eventAttributes(['accountId', 'docsetId', 'documentId', 'contentType'])
  .matches(payload => documentEvent.safeParse(payload).success)
  .map(async ctx => ({
    type: 'document.added',
    id: documentEventId(ctx.input),
    output: ctx.input
  }))
  .build();
