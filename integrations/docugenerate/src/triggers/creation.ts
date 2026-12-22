import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { DocuGenerateClient } from '../lib/client';
import { spec } from '../spec';

const overlapMs = 60 * 60 * 1000;
const eventLimit = 100;
const id = z.string().min(1);
const created = z.number().int().nonnegative().max(8_640_000_000_000_000);
const fields = { created, name: z.string(), filename: z.string(), format: z.string() };
const templateSchema = z.object({ id, ...fields });
const documentSchema = templateSchema.extend({ template_id: id });
const outputSchema = z.object({ ...fields, createdAt: z.string() }).omit({ created: true });
const templateOutput = outputSchema.extend({ templateId: id });
const documentOutput = templateOutput.extend({ documentId: id });
const documentEvent = documentOutput.extend({ type: z.literal('document.generated') });
const selectionSchema = z.object({
  templateId: id.describe('DocuGenerate template to watch. Use List Templates to find its ID.')
});

const metadata = ({ created, name, filename, format }: z.infer<typeof templateSchema>) => ({
  createdAt: new Date(created).toISOString(),
  name,
  filename,
  format
});

// Both lists are unpaged and documented as newest first. Keep an overlapping
// window, repeat it on each poll, and never persist a watermark past unread records.
const recentRows = <T extends { id: string; created: number }>(rows: T[], now: number) => {
  const recent = new Map<string, T>();
  for (const row of rows) {
    if (row.created >= now - overlapMs && row.created <= now && !recent.has(row.id)) {
      recent.set(row.id, row);
      if (recent.size > eventLimit) break;
    }
  }
  return [...recent.values()];
};

const listTemplates = async (client: DocuGenerateClient) =>
  parseWithServiceError(
    z.array(templateSchema),
    await client.listTemplates(),
    'DocuGenerate returned an invalid template list.'
  );

export const documentEvents = triggerGroup(spec, {
  key: 'documents',
  name: 'Stored Document Events',
  description:
    'Watch newly generated documents stored by DocuGenerate for a selected template.',
  selectionSchema,
  eventSchema: documentEvent
})
  .selectionOptions({
    templateId: {
      list: async ctx => {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Invalid DocuGenerate template list page token.');
        }
        const client = new DocuGenerateClient({
          token: ctx.auth.token,
          region: ctx.config.region
        });
        const query = ctx.input.query?.trim().toLowerCase();
        const rows = await listTemplates(client);
        return {
          options: rows
            .filter(row => !query || `${row.name} ${row.id}`.toLowerCase().includes(query))
            .map(row => ({ value: row.id, label: row.name || row.id })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { templateId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a DocuGenerate template to watch.'
      );
      const now = Date.now();
      const client = new DocuGenerateClient({
        token: ctx.auth.token,
        region: ctx.config.region
      });
      const documents = parseWithServiceError(
        z.array(documentSchema),
        await client.listDocuments(templateId),
        'DocuGenerate returned an invalid document list.'
      );
      if (documents.some(row => row.template_id !== templateId)) {
        throw createApiServiceError(
          'DocuGenerate returned documents for a different template.'
        );
      }
      const rows = recentRows(documents, now);
      if (rows.length > eventLimit) ctx.warn('docugenerate_document_poll_event_limit');
      return {
        events: rows.slice(0, eventLimit).map(row => ({
          payload: {
            type: 'document.generated',
            templateId,
            documentId: row.id,
            ...metadata(row)
          },
          idempotencyKey: row.id
        }))
      };
    }
  })
  .routingMatchers(async () => []) // Poll results belong to the connection being polled.
  .build();

export const documentGenerated = SlateTrigger.create(spec, {
  key: 'document_generated',
  name: 'Document Generated and Stored',
  description:
    'A generated document was stored by DocuGenerate. Direct binary responses are not stored and do not trigger this event.'
})
  .triggerGroup(documentEvents)
  .input(documentEvent)
  .output(documentOutput)
  .eventAttributes(['documentId', 'templateId', 'format'])
  .matches(payload => documentEvent.safeParse(payload).success)
  .map(async ctx => {
    const { type, ...output } = ctx.input;
    return { type, id: output.documentId, output };
  })
  .build();
