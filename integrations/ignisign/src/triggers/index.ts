import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { getApiKeyScope } from '../lib/client';
import { spec } from '../spec';

const ownerSchema = z.object({
  appId: z
    .string()
    .min(1)
    .refine(value => value !== '.' && value !== '..'),
  appEnv: z.enum(['DEVELOPMENT', 'STAGING', 'PRODUCTION'])
});
const id = z.string().min(1).max(256);
const terminal = z.enum(['COMPLETED', 'CANCELLED', 'EXPIRED', 'FAILED']);
const eventSchema = z.object({
  signatureRequestId: id,
  status: terminal,
  closedAt: z.iso.datetime()
});
const pageSchema = z.object({
  signatureRequests: z.array(
    ownerSchema.extend({
      _id: id,
      status: z.string().min(1),
      closedAt: z.iso.datetime({ offset: true }).nullish()
    })
  ),
  paginationData: z.object({
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    nbEventsPerPage: z.number().int().positive()
  })
});
const scanSchema = z.object({
  end: z.number().int().nonnegative(),
  nextPage: z.number().int().min(2),
  total: z.number().int().positive(),
  pageSize: z.number().int().positive()
});
const stateSchema = ownerSchema
  .extend({ nextFrom: z.number().int().nonnegative(), scan: scanSchema.optional() })
  .refine(
    ({ nextFrom, scan }) =>
      !scan || (scan.end > nextFrom && scan.nextPage <= Math.ceil(scan.total / scan.pageSize))
  );
type Owner = z.infer<typeof ownerSchema>;
type Page = z.infer<typeof pageSchema>;

const readPage = async (token: string, scope: Owner, page: number): Promise<Page> => {
  const app = encodeURIComponent(scope.appId);
  const env = encodeURIComponent(scope.appEnv);
  let response: Response;
  // Bypass tool diagnostics: the list can include signing parties and document metadata.
  try {
    response = await fetch(
      `https://api.ignisign.io/v4/applications/${app}/envs/${env}/signature-requests?page=${page}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(5_000)
      }
    );
  } catch {
    throw createApiServiceError('Could not read IgniSign signature requests.');
  }
  if (!response.ok) {
    throw createApiServiceError('IgniSign signature request page failed.', {
      upstreamStatus: response.status
    });
  }
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw createApiServiceError('IgniSign returned an invalid signature request page.');
  }
  const result = parseWithServiceError(
    pageSchema,
    raw,
    'IgniSign returned an invalid signature request page.'
  );
  const { paginationData: info, signatureRequests: rows } = result;
  const length = Math.min(
    info.nbEventsPerPage,
    Math.max(0, info.total - (page - 1) * info.nbEventsPerPage)
  );
  if (info.page !== page || rows.length !== length) {
    throw createApiServiceError('IgniSign returned inconsistent pagination.');
  }
  if (
    rows.some(row => row.appId !== scope.appId || row.appEnv !== scope.appEnv) ||
    new Set(rows.map(row => row._id)).size !== rows.length
  ) {
    throw createApiServiceError(
      'IgniSign returned an unexpected or duplicate signature request.'
    );
  }
  return result;
};
const owner = (auth: { token: string; appId?: string; appEnv?: string }) =>
  parseWithServiceError(
    ownerSchema,
    getApiKeyScope(auth.token) ?? auth,
    'Reconnect the IgniSign application and environment.'
  );
const eventId = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([event.signatureRequestId, event.status, event.closedAt]);

export const requestEvents = triggerGroup(spec, {
  key: 'signature_requests',
  name: 'Signature Requests',
  description: 'Terminal request status in the connected IgniSign application environment.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const identity = owner(ctx.auth);
      if (ctx.input.state == null) {
        return { events: [], updatedState: { ...identity, nextFrom: Date.now() } };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid IgniSign poll state.'
      );
      if (state.appId !== identity.appId || state.appEnv !== identity.appEnv) {
        throw createApiServiceError(
          'IgniSign poll state belongs to another application environment.'
        );
      }
      const { scan } = state;
      const end = scan?.end ?? Date.now() - 60_000;
      if (end <= state.nextFrom) return { events: [] };
      const started = Date.now();
      const read = (page: number) => readPage(ctx.auth.token, identity, page);
      const restart = () => {
        ctx.warn({
          message: 'IgniSign list changed during polling; restarting the open window.'
        });
        return { events: [], updatedState: { ...identity, nextFrom: state.nextFrom } };
      };
      const firstPage = await read(1);
      const { nbEventsPerPage: pageSize } = firstPage.paginationData;
      let { total } = firstPage.paginationData;
      let calls = 1;
      // New requests grow the total between polls and only push rows to later
      // pages (re-read and deduplicated); a smaller total can skip rows.
      if (scan && (total < scan.total || scan.pageSize !== pageSize)) return restart();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let page = scan?.nextPage ?? 1; ; page++) {
        const current = page === 1 ? firstPage : await read(page);
        if (page !== 1) calls++;
        const info = current.paginationData;
        if (info.total < total || info.nbEventsPerPage !== pageSize) return restart();
        total = info.total;
        for (const row of current.signatureRequests) {
          const status = terminal.safeParse(row.status);
          if (!status.success || !row.closedAt) continue;
          const closed = Date.parse(row.closedAt);
          if (closed < state.nextFrom || closed >= end) continue;
          const payload = {
            signatureRequestId: row._id,
            status: status.data,
            closedAt: new Date(closed).toISOString()
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
        if (page * pageSize >= total)
          return { events, updatedState: { ...identity, nextFrom: end } };
        if (calls >= 20 || Date.now() - started >= 15_000) {
          return {
            events,
            updatedState: {
              ...identity,
              nextFrom: state.nextFrom,
              scan: {
                end,
                total,
                pageSize,
                nextPage: page + 1
              }
            }
          };
        }
      }
    }
  })
  .routingMatchers(async ctx => [owner(ctx.auth)])
  .build();

export const requestClosed = SlateTrigger.create(spec, {
  key: 'signature_request_closed',
  name: 'Signature Request Closed',
  description: 'A signature request reached a completed, cancelled, expired, or failed status.'
})
  .triggerGroup(requestEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['signatureRequestId', 'status'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'signature_request.closed',
    id: eventId(ctx.input),
    output: ctx.input
  }))
  .build();
