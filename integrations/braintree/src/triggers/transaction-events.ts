import { createHash } from 'node:crypto';
import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { BraintreeGraphQLClient } from '../lib/client';
import { braintreeServiceError } from '../lib/errors';
import { spec } from '../spec';

const query = `
  query NewTransactions($input: TransactionSearchInput!, $after: String) {
    search {
      transactions(input: $input, first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        edges { node { id legacyId status createdAt amount { value currencyIsoCode } } }
      }
    }
  }
`;
const time = z.iso.datetime({ offset: true });
const id = z.string().min(1).max(256);
const cursor = z.string().min(1).max(4096);
const maxPagesPerPoll = 5;
const environment = z.enum(['sandbox', 'production']);
const output = z.object({
  transactionId: id,
  legacyId: id,
  status: z.string().min(1),
  amount: z.string().min(1),
  currency: z.string().min(1),
  createdAt: time,
  environment
});
const event = output.extend({ eventId: z.string().min(1) });
const state = z.object({
  identity: z.string(),
  start: z.number().int().nonnegative(),
  pending: z.object({ end: z.number().int().positive(), cursor }).optional()
});
const response = z.object({
  search: z.object({
    transactions: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: cursor.nullable() }),
      edges: z
        .array(
          z.object({
            node: z.object({
              id,
              legacyId: id,
              status: output.shape.status,
              createdAt: time,
              amount: z.object({
                value: output.shape.amount,
                currencyIsoCode: output.shape.currency
              })
            })
          })
        )
        .max(50)
    })
  })
});
const credentialIdentity = (merchantId: string, publicKey: string, mode: string) =>
  createHash('sha256')
    .update(JSON.stringify([merchantId, publicKey, mode]))
    .digest('hex');

export const transactionEvents = triggerGroup(spec, {
  key: 'transaction_events',
  name: 'Transaction Events',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { merchantId, token } = ctx.auth;
      const mode = ctx.config.environment;
      const identity = JSON.stringify([merchantId, mode]);
      if (ctx.input.state === null) {
        return { events: [], updatedState: { identity, start: Date.now() } };
      }
      const saved = parseWithServiceError(
        state,
        ctx.input.state,
        'Invalid transaction checkpoint.'
      );
      if (saved.identity !== identity)
        throw braintreeServiceError(
          'The transaction checkpoint belongs to a different merchant or environment.'
        );
      // Closed, half-open windows avoid dropping equal timestamps at page and window boundaries.
      const end =
        saved.pending?.end ?? Math.min(Date.now() - 300_000, saved.start + 21_600_000);
      if (end <= saved.start) {
        if (saved.pending) throw braintreeServiceError('Invalid pending transaction window.');
        return { events: [] };
      }
      const client = new BraintreeGraphQLClient({ token, environment: mode });
      const input = {
        createdAt: {
          greaterThanOrEqualTo: new Date(saved.start).toISOString(),
          lessThanOrEqualTo: new Date(end).toISOString()
        }
      };
      const events = new Map<
        string,
        { payload: z.infer<typeof event>; idempotencyKey: string }
      >();
      let after = saved.pending?.cursor ?? null;
      const seenCursors = new Set([after]);
      for (let index = 0; index < maxPagesPerPoll; index++) {
        const result = parseWithServiceError(
          response,
          await client.query(query, { input, after }, 'poll created transactions'),
          'Braintree returned an invalid transaction page.'
        ).search.transactions;
        for (const { node } of result.edges) {
          const created = Date.parse(node.createdAt);
          if (created < saved.start || created >= end) continue;
          const eventId = JSON.stringify([mode, merchantId, node.id]);
          events.set(eventId, {
            idempotencyKey: eventId,
            payload: {
              eventId,
              transactionId: node.id,
              legacyId: node.legacyId,
              status: node.status,
              amount: node.amount.value,
              currency: node.amount.currencyIsoCode,
              createdAt: node.createdAt,
              environment: mode
            }
          });
        }
        if (!result.pageInfo.hasNextPage) {
          return { events: [...events.values()], updatedState: { identity, start: end } };
        }
        const next = result.pageInfo.endCursor;
        if (!next || seenCursors.has(next)) {
          throw braintreeServiceError('Braintree did not advance the transaction cursor.');
        }
        seenCursors.add(next);
        after = next;
      }
      return {
        events: [...events.values()],
        updatedState: { ...saved, pending: { end, cursor: after } }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      credential: credentialIdentity(
        ctx.auth.merchantId,
        ctx.auth.publicKey,
        ctx.config.environment
      )
    }
  ])
  .build();

export const transactionCreated = SlateTrigger.create(spec, {
  key: 'transaction_created',
  name: 'Transaction Created',
  description: 'A new Braintree transaction record was created, regardless of payment status.'
})
  .triggerGroup(transactionEvents)
  .input(event)
  .output(output)
  .eventAttributes(['transactionId', 'legacyId', 'status', 'environment'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: 'transaction.created',
    id: eventId,
    output
  }))
  .build();
