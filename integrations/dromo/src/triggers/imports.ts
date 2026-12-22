import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { DromoClient } from '../lib/client';
import { spec } from '../spec';

const timestamp = z.iso.datetime({ offset: true });
const hourMs = 60 * 60 * 1000;
const recent = (time: string, now: number, windowMs = hourMs) => {
  let millis = Date.parse(time);
  return millis >= now - windowMs && millis <= now;
};
// An upload is dated when it starts, and the user may review it for hours before it completes.
const uploadWindowMs = 12 * hourMs;
const pageLimit = 5;
const pageSize = 200;
const routing = async ({ auth }: { auth: { token: string } }) => [
  {
    organizationCredential: createHash('sha256').update(auth.token).digest('hex')
  }
];
const upload = z.object({
  id: z.string().min(1),
  upload_status: z.enum(['PENDING_UPLOAD', 'PROCESSING', 'PROCESSED', 'FAILED']),
  created_date: timestamp,
  import_identifier: z.string().nullish(),
  import_metadata: z.record(z.string(), z.unknown()).nullish(),
  raw_upload: z.object({ filename: z.string().nullish() }).nullish(),
  total_num_rows: z.number().int().nonnegative().nullish()
});
const uploadPage = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  total_num_uploads: z.number().int().nonnegative(),
  data: z.array(upload)
});
const completedUpload = z.object({
  uploadId: z.string().min(1),
  createdAt: timestamp,
  filename: z.string().nullish(),
  importIdentifier: z.string().nullish(),
  importMetadata: z.record(z.string(), z.unknown()).nullish(),
  rowCount: z.number().int().nonnegative().optional()
});

export const uploadEvents = triggerGroup(spec, {
  key: 'uploads',
  name: 'Completed Uploads',
  eventSchema: completedUpload
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      let client = new DromoClient({ token: ctx.auth.token });
      let now = Date.now();
      let events = new Map<string, z.infer<typeof completedUpload>>();
      let start = 0;
      for (let page = 0; page < pageLimit; page++) {
        let result = parseWithServiceError(
          uploadPage,
          await client.listUploads({ start, end: start + pageSize }),
          'Dromo returned an invalid uploads page.'
        );
        if (result.start !== start)
          throw createApiServiceError('Dromo returned a different upload page.');
        for (let row of result.data) {
          if (
            row.upload_status !== 'PROCESSED' ||
            !recent(row.created_date, now, uploadWindowMs)
          )
            continue;
          events.set(row.id, {
            uploadId: row.id,
            createdAt: row.created_date,
            filename: row.raw_upload?.filename,
            importIdentifier: row.import_identifier,
            importMetadata: row.import_metadata,
            rowCount: row.total_num_rows ?? undefined
          });
        }
        if (start + result.data.length >= result.total_num_uploads) break;
        if (
          !result.data.length ||
          result.end <= start ||
          result.end > start + result.data.length
        ) {
          throw createApiServiceError('Dromo returned a non-advancing upload page.');
        }
        // The order is undocumented. When oldest come first, continue at the newest uploads.
        let [first, last] = [result.data[0], result.data.at(-1)];
        let oldestFirst =
          first && last && Date.parse(first.created_date) < Date.parse(last.created_date);
        start =
          page === 0 && oldestFirst
            ? Math.max(result.end, result.total_num_uploads - pageSize * (pageLimit - 1))
            : result.end;
        if (page === pageLimit - 1) ctx.warn('dromo_uploads_poll_page_limit');
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload }))
      };
    }
  })
  .routingMatchers(routing)
  .build();

export const uploadCompleted = SlateTrigger.create(spec, {
  key: 'upload_completed',
  name: 'Upload Completed'
})
  .triggerGroup(uploadEvents)
  .input(completedUpload)
  .output(completedUpload)
  .eventAttributes(['uploadId', 'importIdentifier'])
  .matches(payload => completedUpload.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'upload.completed', id: input.uploadId, output: input }))
  .build();

const headlessStatuses = ['SUCCESSFUL', 'NEEDS_REVIEW', 'FAILED'] as const;
const headless = z.object({
  id: z.string().min(1),
  schema_id: z.string().min(1).nullish(),
  status: z.enum(['AWAITING_UPLOAD', 'PENDING', 'RUNNING', ...headlessStatuses]),
  original_filename: z.string().nullish(),
  created_date: timestamp,
  modified_date: timestamp
});
const headlessPage = z.object({
  next: z.string().nullable(),
  results: z.array(headless)
});
const headlessEvent = z.object({
  importId: z.string().min(1),
  schemaId: z.string().nullish(),
  status: z.enum(headlessStatuses),
  filename: z.string().nullish(),
  createdAt: timestamp,
  modifiedAt: timestamp
});
const headlessId = (row: z.infer<typeof headlessEvent>) => `${row.importId}:${row.status}`;

export const headlessEvents = triggerGroup(spec, {
  key: 'headless_imports',
  name: 'Headless Import Status',
  eventSchema: headlessEvent
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      let client = new DromoClient({ token: ctx.auth.token });
      let now = Date.now();
      let events = new Map<string, z.infer<typeof headlessEvent>>();
      let offset = 0;
      for (let page = 0; page < pageLimit; page++) {
        let result = parseWithServiceError(
          headlessPage,
          await client.listHeadlessImports({ offset, limit: pageSize }),
          'Dromo returned an invalid Headless imports page.'
        );
        for (let row of result.results) {
          let status = headlessEvent.shape.status.safeParse(row.status);
          if (!status.success || !recent(row.modified_date, now)) continue;
          let event = {
            importId: row.id,
            schemaId: row.schema_id,
            status: status.data,
            filename: row.original_filename,
            createdAt: row.created_date,
            modifiedAt: row.modified_date
          };
          events.set(headlessId(event), event);
        }
        if (result.next === null) break;
        // Consume only the documented numeric offset; never send credentials
        // to the provider-supplied continuation URL.
        let next: string | null;
        try {
          next = new URL(result.next, 'https://app.dromo.io').searchParams.get('offset');
        } catch {
          throw createApiServiceError('Dromo returned an invalid Headless imports page link.');
        }
        let nextOffset = Number(next);
        if (
          !next ||
          !Number.isSafeInteger(nextOffset) ||
          nextOffset <= offset ||
          nextOffset > offset + pageSize
        ) {
          throw createApiServiceError('Dromo returned a non-advancing Headless imports page.');
        }
        offset = nextOffset;
        if (page === pageLimit - 1) ctx.warn('dromo_headless_imports_poll_page_limit');
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload }))
      };
    }
  })
  .routingMatchers(routing)
  .build();

export const headlessTriggers = (
  [
    ['SUCCESSFUL', 'headless_import_completed', 'Headless Import Completed', 'completed'],
    [
      'NEEDS_REVIEW',
      'headless_import_needs_review',
      'Headless Import Needs Review',
      'needs_review'
    ],
    ['FAILED', 'headless_import_failed', 'Headless Import Failed', 'failed']
  ] as const
).map(([status, key, name, action]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(headlessEvents)
    .input(headlessEvent)
    .output(headlessEvent)
    .eventAttributes(['importId', 'schemaId', 'status'])
    .matches(payload => {
      let parsed = headlessEvent.safeParse(payload);
      return parsed.success && parsed.data.status === status;
    })
    .map(async ({ input }) => ({
      type: `headless_import.${action}`,
      id: headlessId(input),
      output: input
    }))
    .build()
);
