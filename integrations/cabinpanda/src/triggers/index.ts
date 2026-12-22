import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const numericId = z.number().int().positive();
const timestamp = z.number().int().nonnegative();
const pageSize = 50;
const maxReads = 20;
const pollDeadlineMs = 15_000;
const overlapMs = 15 * 60_000;
const maxRememberedUids = 2_000;
const maxResponseBytes = 4 * 1024 * 1024;
const hash = (parts: string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const credentialScope = (token: string) => {
  if (!token.trim()) throw createApiServiceError('A CabinPanda API token is required.');
  return hash(['cabinpanda-submissions-v1', token]);
};

const selectionSchema = z.object({
  formId: numericId.describe('Numeric form ID. Call list_forms and use the form’s raw.id.')
});
const rowSchema = z.object({
  id: numericId,
  uid: z.uuid(),
  created_at: z.iso.datetime({ offset: true })
});
const pageSchema = z.object({
  data: z.array(rowSchema).max(pageSize),
  links: z.object({ next: z.string().min(1).nullable() }),
  meta: z.object({
    current_page: numericId,
    last_page: numericId,
    total: z.number().int().nonnegative(),
    per_page: numericId.max(pageSize)
  })
});
const cursorSchema = z.object({
  nextPage: z.number().int().min(2),
  total: numericId,
  perPage: numericId.max(pageSize)
});
const stateSchema = selectionSchema
  .extend({
    activatedAt: timestamp,
    nextFrom: timestamp,
    recent: z.array(z.tuple([rowSchema.shape.uid, timestamp])).max(maxRememberedUids),
    scan: z.object({ end: timestamp, cursor: cursorSchema.optional() }).optional()
  })
  .refine(
    ({ activatedAt, nextFrom, scan }) =>
      activatedAt <= nextFrom &&
      (!scan ||
        (scan.end > nextFrom &&
          (!scan.cursor ||
            scan.cursor.nextPage <= Math.ceil(scan.cursor.total / scan.cursor.perPage))))
  );
const eventSchema = selectionSchema.extend({
  submissionId: numericId,
  submissionUid: rowSchema.shape.uid,
  createdAt: rowSchema.shape.created_at
});
type Page = z.infer<typeof pageSchema>;
const pageUids = (page: Page) => page.data.map(row => row.uid);
const readPage = async (token: string, formId: number, page: number, signal: AbortSignal) => {
  let response: Response;
  try {
    // Submissions include answers. Do not
    // send raw responses through the tool client's diagnostic capture.
    response = await fetch(
      `https://api.cabinpanda.com/api/v1/forms/${formId}/submissions?page=${page}&per_page=${pageSize}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        redirect: 'error',
        signal
      }
    );
  } catch {
    throw createApiServiceError('Could not read CabinPanda submissions.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw createApiServiceError('CabinPanda submission page failed.', {
      upstreamStatus: response.status
    });
  }
  const reader = response.body?.getReader();
  if (!reader) throw createApiServiceError('CabinPanda returned no submission data.');
  const chunks: Uint8Array[] = [];
  let length = 0;
  let raw: unknown;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxResponseBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
    }
    if (length <= maxResponseBytes) {
      raw = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
      );
    }
  } catch {
    throw createApiServiceError('CabinPanda returned unreadable submission data.');
  } finally {
    reader.releaseLock();
  }
  if (length > maxResponseBytes)
    throw createApiServiceError(
      'CabinPanda submission page exceeded the response size limit.'
    );
  const parsed = parseWithServiceError(
    pageSchema,
    raw,
    'CabinPanda returned invalid submission metadata.'
  );
  const { data, links, meta } = parsed;
  const remaining = Math.max(0, meta.total - (page - 1) * meta.per_page);
  if (
    meta.current_page !== page ||
    meta.last_page !== Math.max(1, Math.ceil(meta.total / meta.per_page)) ||
    data.length !== Math.min(meta.per_page, remaining) ||
    Boolean(links.next) !== page < meta.last_page
  ) {
    throw createApiServiceError('CabinPanda returned inconsistent submission pagination.');
  }
  if (new Set(pageUids(parsed)).size !== data.length)
    throw createApiServiceError('CabinPanda returned duplicate submissions in a page.');
  return parsed;
};

export const submissionEvents = triggerGroup(spec, {
  key: 'submissions',
  name: 'Form Submissions',
  description: 'New submission metadata for a selected form.',
  eventSchema,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { formId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a CabinPanda form by its numeric ID.'
      );
      const owner = { formId };
      if (ctx.input.state == null) {
        const now = Date.now();
        return {
          events: [],
          updatedState: { ...owner, activatedAt: now, nextFrom: now, recent: [] }
        };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid CabinPanda polling state.'
      );
      if (state.formId !== formId) {
        throw createApiServiceError('CabinPanda poll state belongs to another form.');
      }
      const started = Date.now();
      const end = state.scan?.end ?? started - 60_000;
      if (end <= state.nextFrom) return { events: [] };
      const since = Math.max(state.activatedAt, state.nextFrom - overlapMs);
      const deadline = AbortSignal.timeout(pollDeadlineMs);
      const checkDeadline = () => {
        if (deadline.aborted || Date.now() - started >= pollDeadlineMs)
          throw createApiServiceError('CabinPanda submission poll exceeded its time limit.');
      };
      const read = async (page: number) => {
        checkDeadline();
        try {
          const result = await readPage(ctx.auth.token, formId, page, deadline);
          checkDeadline();
          return result;
        } catch (error) {
          checkDeadline();
          throw error;
        }
      };
      const restart = () => {
        ctx.warn({
          message: 'CabinPanda submission pagination changed; restarting the open window.'
        });
        return { events: [], updatedState: { ...state, scan: { end } } };
      };
      const firstPage = await read(1);
      const { per_page: perPage } = firstPage.meta;
      let { total } = firstPage.meta;
      const cursor = state.scan?.cursor;
      let calls = 1;
      // New submissions grow the total between polls and only push rows to later
      // pages (re-read and deduplicated); a smaller total can skip rows.
      if (cursor && (total < cursor.total || cursor.perPage !== perPage)) return restart();

      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const recent = new Map(state.recent);
      const rememberSince = (floor: number) => {
        const retained = [...recent].filter(([, created]) => created >= floor);
        if (retained.length <= maxRememberedUids) return retained;
        ctx.warn({ message: 'CabinPanda submission replay exceeded its UID memory limit.' });
        return retained.sort((a, b) => b[1] - a[1]).slice(0, maxRememberedUids);
      };
      for (let page = cursor?.nextPage ?? 1; ; page++) {
        const current = page === 1 ? firstPage : await read(page);
        if (page !== 1) calls++;
        if (current.meta.total < total || current.meta.per_page !== perPage) return restart();
        total = current.meta.total;
        for (const row of current.data) {
          const created = Date.parse(row.created_at);
          if (created < since || created >= end || recent.has(row.uid)) continue;
          recent.set(row.uid, created);
          events.push({
            payload: {
              formId,
              submissionId: row.id,
              submissionUid: row.uid,
              createdAt: row.created_at
            },
            idempotencyKey: row.uid
          });
        }
        if (page >= current.meta.last_page) {
          return {
            events,
            updatedState: {
              ...owner,
              activatedAt: state.activatedAt,
              nextFrom: end,
              recent: rememberSince(Math.max(state.activatedAt, end - overlapMs))
            }
          };
        }
        if (calls >= maxReads || Date.now() - started >= pollDeadlineMs - 3_000) {
          return {
            events,
            updatedState: {
              ...owner,
              activatedAt: state.activatedAt,
              nextFrom: state.nextFrom,
              recent: rememberSince(since),
              scan: {
                end,
                cursor: { nextPage: page + 1, total, perPage }
              }
            }
          };
        }
      }
    }
  })
  .routingMatchers(async ctx => [{ credentialScope: credentialScope(ctx.auth.token) }])
  .build();

export const submissionCreated = SlateTrigger.create(spec, {
  key: 'submission_created',
  name: 'Form Submission Created',
  description: 'A new form submission was observed. Submitted answers are not included.'
})
  .triggerGroup(submissionEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['formId', 'submissionUid'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'submission.created',
    id: ctx.input.submissionUid,
    output: ctx.input
  }))
  .build();
