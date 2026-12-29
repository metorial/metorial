import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { hellosignServiceError } from '../lib/errors';
import { spec } from '../spec';

const type = 'signature_request.created';
const id = z.string().min(1).max(128);
const epoch = z.number().int().nonnegative().max(253_402_300_799);
const state = z.object({
  accountId: id,
  from: epoch,
  scan: z
    .object({
      to: epoch,
      page: z.number().int().positive(),
      total: z.number().int().nonnegative().optional()
    })
    .nullable()
});
const pageSize = 100;
const pageSchema = z.object({
  signature_requests: z
    .array(
      z.object({
        signature_request_id: id,
        title: z.string().nullish(),
        created_at: epoch,
        requester_email_address: z.string().nullish()
      })
    )
    .max(pageSize),
  list_info: z.object({
    page: z.number().int().positive(),
    num_pages: z.number().int().nonnegative(),
    // Nullable in Dropbox Sign's OpenAPI ListInfoResponse.
    num_results: z.number().int().nonnegative().nullish()
  })
});
const output = z.object({
  accountId: id,
  signatureRequestId: id,
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
  requesterEmail: z.string().nullable()
});
const eventSchema = output.extend({ type: z.literal(type) });
const eventId = (e: z.infer<typeof output>) => `${e.accountId}:${e.signatureRequestId}`;
const getIdentity = async (client: Client) => ({
  accountId: parseWithServiceError(
    id,
    (await client.getAccount())?.account_id,
    'Dropbox Sign did not identify the connected account.'
  )
});
const iso = (value: number) => new Date(value * 1000).toISOString();

export const signatureRequests = triggerGroup(spec, {
  key: 'signature_requests',
  name: 'Signature Requests',
  description: 'New signature requests visible to the connected Dropbox Sign account.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const identity = await getIdentity(client);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state == null) {
        return { events: [], updatedState: { ...identity, from: now + 1, scan: null } };
      }
      const saved = parseWithServiceError(
        state,
        ctx.input.state,
        'Invalid Dropbox Sign signature request checkpoint.'
      );
      if (saved.accountId !== identity.accountId)
        throw hellosignServiceError(
          'The Dropbox Sign checkpoint belongs to a different account.'
        );
      // The search index is eventually consistent; query settled windows only.
      const to = saved.scan?.to ?? Math.min(now - 300, saved.from + 86_399);
      if (to < saved.from) return { events: [] };
      let page = saved.scan?.page ?? 1;
      let total = saved.scan?.total;
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (let budget = 0; budget < 5; budget++, page++) {
        const { signature_requests: rows, list_info: info } = parseWithServiceError(
          pageSchema,
          await client.fetchSignatureRequestPage({
            page,
            pageSize,
            query: `created:[${iso(saved.from)} TO ${iso(to)}]`
          }),
          'Dropbox Sign returned an invalid signature request page.'
        );
        const count = info.num_results ?? undefined;
        if (
          info.page !== page ||
          (count !== undefined && count > 0 && info.num_pages !== Math.ceil(count / pageSize))
        ) {
          throw hellosignServiceError(
            'Dropbox Sign returned inconsistent signature request pagination.'
          );
        }
        if (total !== undefined && count !== undefined && count !== total) {
          // Offset pages could have shifted. Replay this same time window from page one.
          return {
            events: [],
            updatedState: { ...identity, from: saved.from, scan: { to, page: 1 } }
          };
        }
        total = count ?? total;
        if (
          count !== undefined &&
          rows.length !== Math.max(0, Math.min(pageSize, count - (page - 1) * pageSize))
        ) {
          throw hellosignServiceError(
            'Dropbox Sign returned an incomplete signature request page.'
          );
        }
        for (const row of rows) {
          if (row.created_at < saved.from || row.created_at > to) continue;
          const payload: z.infer<typeof eventSchema> = {
            ...identity,
            type,
            signatureRequestId: row.signature_request_id,
            title: row.title ?? null,
            requesterEmail: row.requester_email_address ?? null,
            createdAt: iso(row.created_at)
          };
          const idempotencyKey = eventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        if (page >= info.num_pages) {
          return {
            events: [...events.values()],
            updatedState: { ...identity, from: to + 1, scan: null }
          };
        }
      }
      return {
        events: [...events.values()],
        updatedState: { ...identity, from: saved.from, scan: { to, page, total } }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [await getIdentity(new Client(auth))])
  .build();

export const signatureRequestCreated = SlateTrigger.create(spec, {
  key: 'signature_request_created',
  name: 'Signature Request Created'
})
  .triggerGroup(signatureRequests)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['accountId', 'signatureRequestId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: eventId(output), output }))
  .build();
