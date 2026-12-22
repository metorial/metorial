import { createHash } from 'node:crypto';
import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { PlaidClient } from '../lib/client';
import { invalid } from '../lib/validation';
import { spec } from '../spec';

const environment = z.enum(['sandbox', 'production']);
const stages = z.enum([
  'pending',
  'posted',
  'settled',
  'funds_available',
  'cancelled',
  'failed',
  'returned'
]);
const cursor = z.number().int().nonnegative();
const output = z.object({
  eventId: z.string().regex(/^\d+$/),
  transferId: z.string().min(1),
  accountId: z.string().min(1),
  status: stages,
  direction: z.enum(['debit', 'credit']),
  amount: z.string().regex(/^\d+\.\d{2}$/),
  occurredAt: z.iso.datetime({ offset: true }),
  environment,
  failureReason: z
    .object({
      failure_code: z.string().nullish(),
      description: z.string().nullish()
    })
    .nullish()
});
const row = z.object({
  transfer_id: output.shape.transferId,
  account_id: output.shape.accountId,
  event_type: stages,
  transfer_type: output.shape.direction,
  transfer_amount: output.shape.amount,
  timestamp: output.shape.occurredAt,
  failure_reason: output.shape.failureReason
});
const checkpoint = z.object({ identity: z.string(), afterId: cursor });
const identityFor = (clientId: string, mode: string) =>
  createHash('sha256')
    .update(JSON.stringify([clientId, mode]))
    .digest('hex');
const eventKey = (event: z.infer<typeof output>) => `${event.environment}:${event.eventId}`;

export const transferEvents = triggerGroup(spec, {
  key: 'transfer_events',
  name: 'Transfer Events',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new PlaidClient({ ...ctx.auth, environment: ctx.config.environment });
      const identity = identityFor(ctx.auth.clientId, client.environment);
      if (ctx.input.state === null) {
        const { transfer_events } = await client.latestTransferEvents();
        if (transfer_events.length > 1)
          invalid('Plaid returned more than one baseline event.');
        return {
          events: [],
          updatedState: { identity, afterId: transfer_events[0]?.event_id ?? 0 }
        };
      }

      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Plaid transfer checkpoint.'
      );
      if (saved.identity !== identity)
        invalid(
          'The transfer checkpoint belongs to a different Plaid application or environment.'
        );

      const { transfer_events } = await client.syncTransferEvents(saved.afterId);
      if (transfer_events.length > 100) invalid('Plaid returned too many transfer events.');
      let afterId = saved.afterId;
      const events: { payload: z.infer<typeof output>; idempotencyKey: string }[] = [];
      // Sync returns the next events by sequential ID. Commit this complete page,
      // including unrelated event types, so a busy account can catch up across polls.
      for (const raw of transfer_events.toSorted((a, b) => a.event_id - b.event_id)) {
        if (raw.event_id <= afterId)
          invalid('Plaid did not advance the transfer event cursor.');
        afterId = raw.event_id;
        if (typeof raw.event_type !== 'string')
          invalid('Plaid omitted a transfer event type.');
        if (!stages.safeParse(raw.event_type).success) continue;

        const parsed = parseWithServiceError(
          row,
          raw,
          'Plaid returned an invalid transfer event.'
        );
        const payload = {
          eventId: String(raw.event_id),
          transferId: parsed.transfer_id,
          accountId: parsed.account_id,
          status: parsed.event_type,
          direction: parsed.transfer_type,
          amount: parsed.transfer_amount,
          occurredAt: parsed.timestamp,
          environment: client.environment,
          failureReason: parsed.failure_reason
        };
        events.push({ payload, idempotencyKey: eventKey(payload) });
      }
      return { events, updatedState: { identity, afterId } };
    }
  })
  .routingMatchers(async ctx => [
    { application: identityFor(ctx.auth.clientId, ctx.config.environment) }
  ])
  .build();

export const transferStatusChanged = SlateTrigger.create(spec, {
  key: 'transfer_status_changed',
  name: 'Transfer Status Changed',
  description: 'A Plaid transfer advanced through a supported lifecycle stage.'
})
  .triggerGroup(transferEvents)
  .input(output)
  .output(output)
  .eventAttributes(['transferId', 'accountId', 'status', 'environment'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: `transfer.${input.status}`,
    id: eventKey(input),
    output: input
  }))
  .build();
