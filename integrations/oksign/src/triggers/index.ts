import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const pollInterval = 900;
const maxWindowMs = 6 * 60 * 60_000;
const id = z.string().trim().min(1);
const ownerSchema = z.object({ accountNumber: z.string().regex(/^\d+$/), orgToken: id });
const eventSchema = z.object({
  sourceDocumentId: id,
  signedDocumentId: id,
  signedAt: z.iso.datetime(),
  signaturesRequired: z.number().int().nonnegative(),
  signaturesValid: z.number().int().nonnegative()
});
const rowSchema = z.object({
  accountnbr: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]),
  orgtoken: id,
  source_docid: id,
  signed_docid: id,
  ts: z.iso.datetime({ offset: true }),
  nbrOfSigaturesRequired: eventSchema.shape.signaturesRequired,
  nbrOfSigaturesValid: eventSchema.shape.signaturesValid
});
const stateSchema = ownerSchema.extend({ nextFrom: z.number().int().min(1000).max(8.64e15) });

const eventId = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([
    event.sourceDocumentId,
    event.signedDocumentId,
    event.signedAt,
    event.signaturesValid
  ]);
const iso = (ms: number) => new Date(ms).toISOString();
// The documented header format has a numeric offset and no milliseconds.
const headerTime = (ms: number) => iso(ms).replace('.000Z', '+00:00');
const signedResponse = z.object({ status: z.literal('OK'), reason: z.array(rowSchema) });
const readSigned = async (token: string, from: string, to: string) => {
  let response: Response;
  // The tool client captures raw responses for diagnostics; signing rows can contain signer data.
  try {
    response = await fetch('https://oksign.be/services/rest/v1/documents/signed', {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-oksign-authorization': token,
        'x-oksign-starttime': from,
        'x-oksign-endtime': to
      },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000)
    });
  } catch {
    throw createApiServiceError('Could not read OKSign signing events.');
  }
  if (!response.ok) {
    throw createApiServiceError('OKSign signing events request failed.', {
      upstreamStatus: response.status
    });
  }
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw createApiServiceError('OKSign returned an invalid signing response.');
  }
  return parseWithServiceError(
    signedResponse,
    raw,
    'OKSign returned an invalid signing event.'
  ).reason;
};
const owner = (auth: { token: string; accountNumber: string; orgToken: string }) => {
  const parsed = parseWithServiceError(ownerSchema, auth, 'Reconnect the OKSign account.');
  const [account, , org] = auth.token.split(';');
  if (account !== parsed.accountNumber || org !== parsed.orgToken) {
    throw createApiServiceError(
      'Reconnect with matching OKSign account and organizational tokens.'
    );
  }
  return parsed;
};

export const documentSigningEvents = triggerGroup(spec, {
  key: 'document_signing',
  name: 'Document Signing',
  description:
    'Signing activity for documents uploaded with the connected organizational token.',
  eventSchema
})
  .polling({
    intervalSeconds: pollInterval,
    async pollEvents(ctx) {
      const identity = owner(ctx.auth);
      // The service uses second-resolution examples. Lag one minute for newly indexed rows.
      const now = Math.floor(Date.now() / 1000) * 1000;
      if (ctx.input.state == null) {
        return { events: [], updatedState: { ...identity, nextFrom: now } };
      }
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid OKSign poll state.'
      );
      if (
        state.accountNumber !== identity.accountNumber ||
        state.orgToken !== identity.orgToken
      ) {
        throw createApiServiceError(
          'OKSign poll state belongs to another account or organizational token.'
        );
      }
      const end = Math.min(now - 60_000, state.nextFrom + maxWindowMs);
      if (end <= state.nextFrom) return { events: [] };

      // Query one second before the inclusive lower edge so either provider boundary
      // convention is safe. Emit only [nextFrom, end); the upper edge belongs to the next poll.
      const rows = await readSigned(
        ctx.auth.token,
        headerTime(state.nextFrom - 1000),
        headerTime(end)
      );
      const events = new Map<string, z.infer<typeof eventSchema>>();
      for (const row of rows) {
        if (
          String(row.accountnbr) !== identity.accountNumber ||
          row.orgtoken !== identity.orgToken
        ) {
          continue;
        }
        const signedAt = Date.parse(row.ts);
        if (signedAt < state.nextFrom || signedAt >= end) continue;
        const payload = {
          sourceDocumentId: row.source_docid,
          signedDocumentId: row.signed_docid,
          signedAt: iso(signedAt),
          signaturesRequired: row.nbrOfSigaturesRequired,
          signaturesValid: row.nbrOfSigaturesValid
        };
        events.set(eventId(payload), payload);
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState: { ...identity, nextFrom: end }
      };
    }
  })
  .routingMatchers(async ctx => [owner(ctx.auth)])
  .build();

export const documentSigned = SlateTrigger.create(spec, {
  key: 'document_signed',
  name: 'Document Signed',
  description: 'A signature was applied. A document can still require additional signatures.'
})
  .triggerGroup(documentSigningEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['sourceDocumentId', 'signedDocumentId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({ type: 'document.signed', id: eventId(ctx.input), output: ctx.input }))
  .build();
