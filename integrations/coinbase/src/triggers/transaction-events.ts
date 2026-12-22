import { allOf, parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { coinbaseOAuthAuthMethods } from '../lib/auth-methods';
import { CoinbaseClient } from '../lib/client';
import { coinbaseServiceError } from '../lib/errors';
import { spec } from '../spec';

const id = z.uuid();
const time = z.iso.datetime({ offset: true });
const selection = z.object({
  accountId: id.describe('The authorized Coinbase account to watch.')
});
const identity = z.object({ id });
const account = identity.extend({ name: z.string() });
const pagination = z.object({ next_uri: z.string().nullable() });
const amount = z.object({ amount: z.string(), currency: z.string() });
const page = z.object({
  pagination,
  data: z
    .array(
      z.object({
        id,
        type: z.string().min(1),
        status: z.string().min(1),
        amount,
        created_at: time,
        resource: z.literal('transaction'),
        resource_path: z.string()
      })
    )
    .max(100)
});
const output = z.object({
  accountId: id,
  transactionId: id,
  transactionType: z.string(),
  status: z.string(),
  amount,
  createdAt: time
});
const event = output.extend({ eventId: z.string() });
const state = z.object({ ownerId: id, accountId: id, anchor: id.nullable() });

const oauthClient = (auth: { token: string; expiresAt?: string; refreshToken?: string }) => {
  // Only OAuth sessions carry an expiration or refresh token; Commerce keys are separate.
  if (!auth.expiresAt && !auth.refreshToken)
    throw coinbaseServiceError('Connect with Coinbase OAuth to watch account transactions.');
  return new CoinbaseClient(auth);
};
const owner = async (client: CoinbaseClient) =>
  parseWithServiceError(
    identity,
    await client.getCurrentUser(),
    'Coinbase returned an invalid user.'
  ).id;

export const transactionEvents = triggerGroup(spec, {
  key: 'transaction_events',
  name: 'Account Transaction Events',
  eventSchema: event,
  selectionSchema: selection
})
  .selectionOptions({
    accountId: {
      list: async ctx => {
        const client = oauthClient(ctx.auth);
        const startingAfter =
          ctx.input.pageToken == null
            ? undefined
            : parseWithServiceError(
                id,
                ctx.input.pageToken,
                'Invalid Coinbase account cursor.'
              );
        const result = parseWithServiceError(
          z.object({ data: z.array(account).max(100), pagination }),
          await client.listAccounts({ limit: 100, startingAfter }),
          'Coinbase returned an invalid account page.'
        );
        const next = result.pagination.next_uri ? result.data.at(-1)?.id : null;
        if (result.pagination.next_uri && (!next || next === startingAfter)) {
          throw coinbaseServiceError('Coinbase did not advance the account cursor.');
        }
        const query = ctx.input.query?.trim().toLowerCase();
        return {
          options: result.data
            .filter(
              account =>
                !query ||
                account.name.toLowerCase().includes(query) ||
                account.id.includes(query)
            )
            .map(account => ({ value: account.id, label: account.name })),
          nextPageToken: next ?? null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { accountId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select an authorized Coinbase account.'
      );
      const client = oauthClient(ctx.auth);
      const ownerId = await owner(client);
      const saved =
        ctx.input.state === null
          ? null
          : parseWithServiceError(
              state,
              ctx.input.state,
              'Invalid Coinbase transaction checkpoint.'
            );
      if (saved && (saved.ownerId !== ownerId || saved.accountId !== accountId)) {
        throw coinbaseServiceError(
          'The transaction checkpoint belongs to a different account.'
        );
      }
      if (!saved) {
        const account = parseWithServiceError(
          identity,
          await client.getAccount(accountId),
          'Coinbase returned an invalid account.'
        );
        if (account.id !== accountId)
          throw coinbaseServiceError('The selected Coinbase account changed.');
      }
      const result = parseWithServiceError(
        page,
        await client.listTransactions(accountId, {
          limit: saved ? 100 : 1,
          startingAfter: saved?.anchor ?? undefined,
          order: saved ? 'asc' : 'desc'
        }),
        'Coinbase returned an invalid transaction page.'
      );
      if (
        (result.pagination.next_uri && !result.data.length) ||
        new Set(result.data.map(item => item.id)).size !== result.data.length ||
        result.data.some(
          item =>
            item.id === saved?.anchor ||
            item.resource_path !== `/v2/accounts/${accountId}/transactions/${item.id}`
        )
      ) {
        throw coinbaseServiceError(
          'Coinbase returned a mismatched account or non-advancing transaction page.'
        );
      }
      // Take the newest existing entry as the initial baseline; then read oldest-first
      // after the saved ID so heavy traffic cannot displace an unread page.
      if (!saved)
        return {
          events: [],
          updatedState: { ownerId, accountId, anchor: result.data[0]?.id ?? null }
        };
      return {
        events: result.data.map(item => {
          const eventId = `${accountId}:${item.id}`;
          return {
            idempotencyKey: eventId,
            payload: {
              eventId,
              accountId,
              transactionId: item.id,
              transactionType: item.type,
              status: item.status,
              amount: item.amount,
              createdAt: item.created_at
            }
          };
        }),
        updatedState: { ownerId, accountId, anchor: result.data.at(-1)?.id ?? saved.anchor }
      };
    }
  })
  .routingMatchers(async ctx => [{ ownerId: await owner(oauthClient(ctx.auth)) }])
  .build();

export const transactionCreated = SlateTrigger.create(spec, {
  key: 'transaction_created',
  name: 'Account Transaction Created',
  description: 'A new Coinbase account transaction appeared, including pending records.'
})
  .triggerGroup(transactionEvents)
  .authMethods(coinbaseOAuthAuthMethods)
  .scopes(allOf('wallet:user:read', 'wallet:accounts:read', 'wallet:transactions:read'))
  .input(event)
  .output(output)
  .eventAttributes(['accountId', 'transactionId', 'transactionType', 'status'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: 'transaction.created',
    id: eventId,
    output
  }))
  .build();
