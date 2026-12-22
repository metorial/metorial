import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const PAGE_SIZE = 100;
const MAX_BASES = 100;
const MAX_PAGES = 120;
const id = z.string().min(1).max(256);
const stamp = z.iso.datetime({ offset: true });
const pagination = z.object({ page: z.number().int().nonnegative(), has_more: z.boolean() });
const basesPage = z.object({
  data: z.array(z.object({ id })).max(PAGE_SIZE),
  pagination
});
const insertionsPage = z.object({
  data: z
    .array(
      z.object({
        id,
        file_id: id,
        knowledge_base_id: id,
        status: z.string().nullable(),
        updated_at: stamp.nullish(),
        file: z
          .object({ id, name: z.string().nullish(), mime_type: z.string().nullish() })
          .nullish()
      })
    )
    .max(PAGE_SIZE),
  pagination
});
const revision = z.number().int().positive();
const stateSchema = z.object({
  credentialScope: z.string(),
  files: z
    .array(z.object({ key: z.string(), status: z.string().nullable(), revision }))
    .max(MAX_PAGES * PAGE_SIZE)
});
const output = z.object({
  insertionId: id,
  fileId: id,
  knowledgeBaseId: id,
  status: z.enum(['succeeded_insertion', 'failed_insertion', 'reindex_required']),
  updatedAt: stamp.optional(),
  fileName: z.string().optional(),
  mimeType: z.string().optional()
});
const event = output.extend({ revision });
type Event = z.infer<typeof event>;
const types = {
  succeeded_insertion: 'knowledge_file.indexed',
  failed_insertion: 'knowledge_file.indexing_failed',
  reindex_required: 'knowledge_file.reindex_required'
} as const;
const eventId = (row: Event) =>
  `${types[row.status]}:${encodeURIComponent(row.knowledgeBaseId)}:${encodeURIComponent(row.insertionId)}:${row.updatedAt ?? row.revision}`;
const identity = (token: string) => ({
  credentialScope: createHash('sha256').update(token.trim()).digest('base64url')
});
const sourceError = (message: string) =>
  createApiServiceError(message, { reason: 'textcortex_knowledge_poll_invalid' });

export const knowledgeFileEvents = triggerGroup(spec, {
  key: 'knowledge_file_indexing',
  name: 'Knowledge File Indexing',
  eventSchema: event
})
  .routingMatchers(async ctx => [identity(ctx.auth.token)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const scope = identity(ctx.auth.token);
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved TextCortex indexing checkpoint.'
            );
      const state = previous?.credentialScope === scope.credentialScope ? previous : null;
      const client = new Client(ctx.auth);
      let requests = 0;
      const consumePage = () => {
        if (++requests > MAX_PAGES)
          throw sourceError('TextCortex indexing exceeded the polling page limit.');
      };
      const baseIds = new Set<string>();
      for (let page = 0; ; page++) {
        consumePage();
        const batch = parseWithServiceError(
          basesPage,
          await client.listKnowledgeBases(page, PAGE_SIZE),
          'TextCortex returned an invalid knowledge base page.'
        );
        if (batch.pagination.page !== page)
          throw sourceError('TextCortex returned the wrong knowledge base page.');
        for (const base of batch.data) baseIds.add(base.id);
        if (baseIds.size > MAX_BASES)
          throw sourceError('TextCortex knowledge base discovery exceeded the polling limit.');
        if (!batch.pagination.has_more) break;
      }

      const old = new Map(state?.files.map(row => [row.key, row]));
      const files = new Map<string, z.infer<typeof stateSchema>['files'][number]>();
      const events: { payload: Event; idempotencyKey: string }[] = [];
      for (const knowledgeBaseId of baseIds) {
        for (let page = 0; ; page++) {
          consumePage();
          const batch = parseWithServiceError(
            insertionsPage,
            await client.listKnowledgeBaseFiles(knowledgeBaseId, page, PAGE_SIZE),
            'TextCortex returned an invalid knowledge base file page.'
          );
          if (batch.pagination.page !== page)
            throw sourceError('TextCortex returned the wrong file page.');
          for (const row of batch.data) {
            if (
              row.knowledge_base_id !== knowledgeBaseId ||
              (row.file && row.file.id !== row.file_id)
            ) {
              throw sourceError('TextCortex returned a mismatched knowledge base file.');
            }
            const key = JSON.stringify([knowledgeBaseId, row.id]);
            if (files.has(key)) continue;
            const before = old.get(key);
            const revision = (before?.revision ?? 0) + (before?.status === row.status ? 0 : 1);
            files.set(key, { key, status: row.status, revision });
            if (!state || before?.status === row.status) continue;
            const status = output.shape.status.safeParse(row.status);
            if (!status.success) continue;
            const payload = {
              insertionId: row.id,
              fileId: row.file_id,
              knowledgeBaseId,
              status: status.data,
              updatedAt: row.updated_at ?? undefined,
              fileName: row.file?.name ?? undefined,
              mimeType: row.file?.mime_type ?? undefined,
              revision
            };
            events.push({ payload, idempotencyKey: eventId(payload) });
          }
          if (!batch.pagination.has_more) break;
        }
      }
      return { events, updatedState: { ...scope, files: [...files.values()] } };
    }
  })
  .build();

function knowledgeFileTrigger(
  status: Event['status'],
  key: string,
  name: string,
  description: string
) {
  const input = event.extend({ status: z.literal(status) });
  return SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(knowledgeFileEvents)
    .input(input)
    .output(output)
    .eventAttributes(['insertionId', 'fileId', 'knowledgeBaseId', 'status'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { revision, ...fields } }) => ({
      type: types[fields.status],
      id: eventId({ revision, ...fields }),
      output: fields
    }))
    .build();
}

export const knowledgeFileIndexed = knowledgeFileTrigger(
  'succeeded_insertion',
  'knowledge_file_indexed',
  'Knowledge File Indexed',
  'A file is ready to search in a TextCortex knowledge base.'
);
export const knowledgeFileIndexingFailed = knowledgeFileTrigger(
  'failed_insertion',
  'knowledge_file_indexing_failed',
  'Knowledge File Indexing Failed',
  'TextCortex reported a failure indexing a knowledge base file.'
);
export const knowledgeFileReindexRequired = knowledgeFileTrigger(
  'reindex_required',
  'knowledge_file_reindex_required',
  'Knowledge File Needs Reindexing',
  'TextCortex reported that a knowledge base file must be reindexed.'
);
