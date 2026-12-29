import { createHash } from 'node:crypto';
import { createApiServiceError, getUpstreamErrorStatus, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageBudget = 12;
const settleMs = 120_000;
const hourMs = 3_600_000;
export const changes = ['created', 'updated'] as const;
const dates = { created: 'dateCreated', updated: 'dateUpdated' } as const;
const timeSchema = z.iso.datetime({ offset: true });
// The v4 account schema allows null dates and flags: https://developer.forcemanager.com/openapi.yaml
const accountSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().nullish(),
  dateCreated: timeSchema.nullish(),
  dateUpdated: timeSchema.nullish(),
  deleted: z.boolean().nullish()
});
const pageSchema = z.array(accountSchema);
const checkpointTime = z.number().int().min(0).max(8.64e15);
const stateSchema = z
  .object({
    from: checkpointTime,
    pending: z
      .object({
        until: checkpointTime,
        change: z.enum(changes),
        beforeId: accountSchema.shape.id.nullable()
      })
      .optional()
  })
  .refine(
    ({ from, pending }) => !pending || (pending.until > from && pending.until - from <= hourMs)
  );
export const eventSchema = z.object({
  change: z.enum(changes),
  accountId: z.number().int().positive(),
  name: z.string().nullish(),
  occurredAt: timeSchema
});
export const eventId = (event: z.infer<typeof eventSchema>) =>
  `account:${event.accountId}:${event.change}:${Date.parse(event.occurredAt)}`;

export const accountEvents = triggerGroup(spec, {
  key: 'accounts',
  name: 'Accounts',
  description:
    'Check Sage Sales Management for new accounts and changes to existing accounts.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null) return { events: [], updatedState: { from: now } };
      const state = stateSchema.safeParse(ctx.input.state);
      if (!state.success)
        throw createApiServiceError('Invalid saved Sage Sales Management polling checkpoint.');
      const { from, pending } = state.data;
      const until = pending?.until ?? Math.min(now - settleMs, from + hourMs);
      if (until <= from) return { events: [] };
      let client = new Client(ctx.auth);
      let refreshed = false;
      const events: { idempotencyKey: string; payload: z.infer<typeof eventSchema> }[] = [];
      let change = pending?.change ?? 'created';
      let beforeId = pending?.beforeId ?? null;
      let finished = false;

      for (let request = 0; request < pageBudget; request++) {
        const field = dates[change];
        let raw: unknown;
        try {
          raw = await client.listAccountChangePage(field, from, until, beforeId);
        } catch (error) {
          if (refreshed || getUpstreamErrorStatus(error) !== 401) throw error;
          refreshed = true;
          const token = await Client.login(ctx.auth.publicKey, ctx.auth.privateKey);
          client = new Client({ ...ctx.auth, token });
          raw = await client.listAccountChangePage(field, from, until, beforeId);
        }
        const page = pageSchema.safeParse(raw);
        if (!page.success)
          throw createApiServiceError(
            'Sage Sales Management returned an invalid accounts page.'
          );
        if (!page.data.length) {
          if (change === 'updated') {
            finished = true;
            break;
          }
          change = 'updated';
          beforeId = null;
          continue;
        }

        // Validate the cursor even for rows that do not produce an event.
        for (const account of page.data) {
          if (beforeId !== null && account.id >= beforeId)
            throw createApiServiceError(
              'Sage Sales Management did not return accounts in descending ID order below the cursor.'
            );
          beforeId = account.id;
          const occurredAt = account[field];
          const timestamp = occurredAt ? Date.parse(occurredAt) : Number.NaN;
          if (
            !occurredAt ||
            !Number.isFinite(timestamp) ||
            timestamp < from ||
            timestamp >= until
          )
            throw createApiServiceError(
              'Sage Sales Management returned an account outside the requested change window.'
            );
          if (account.deleted) continue;
          if (
            change === 'updated' &&
            account.dateCreated &&
            timestamp <= Date.parse(account.dateCreated)
          )
            continue;
          const payload = { change, occurredAt, accountId: account.id, name: account.name };
          events.push({ idempotencyKey: eventId(payload), payload });
        }
      }
      return {
        events,
        updatedState: finished
          ? { from: until }
          : { from, pending: { until, change, beforeId } }
      };
    }
  })
  .routingMatchers(async ctx => {
    const key = ctx.auth.publicKey;
    return key ? [{ connection: createHash('sha256').update(key).digest('hex') }] : [];
  })
  .build();
