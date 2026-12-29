import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { NerdGraphClient } from '../lib/client';
import { spec } from '../spec';

const epoch = z.number().int().nonnegative();
const issue = z.object({
  issueId: z.string().min(1).max(128),
  accountIds: z.array(z.number().int().positive()),
  title: z.array(z.string()),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
  state: z.string(),
  eventType: z.string(),
  updatedAt: epoch
});
const output = z.object({
  accountId: z.number().int().positive(),
  issueId: issue.shape.issueId,
  title: z.string().optional(),
  priority: issue.shape.priority,
  state: z.enum(['ACTIVATED', 'CLOSED']),
  changedAt: epoch
});
const payloadSchema = output.extend({ region: z.enum(['us', 'eu']) });
const response = z.object({
  issues: z.array(issue),
  nextCursor: z.string().max(2048).nullish()
});
const checkpoint = z.object({
  accountId: output.shape.accountId,
  region: payloadSchema.shape.region,
  from: epoch,
  active: z
    .object({
      to: epoch,
      cursor: z.string().min(1).max(2048),
      pages: z.number().int().positive()
    })
    .optional()
});
const eventId = (record: z.infer<typeof payloadSchema>) =>
  `${record.region}:${record.accountId}:${record.issueId}:${record.state}:${record.changedAt}`;

export const issueEvents = triggerGroup(spec, {
  key: 'issue_events',
  name: 'Alert Issue Events',
  eventSchema: payloadSchema
})
  .routingMatchers(async ({ config }) => [
    { region: config.region, accountId: config.accountId }
  ])
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { region } = ctx.config;
      const accountId = Number(ctx.config.accountId);
      if (
        !/^[1-9]\d*$/.test(ctx.config.accountId) ||
        !Number.isSafeInteger(accountId) ||
        accountId > 2147483647
      ) {
        throw createApiServiceError('Enter a valid New Relic account ID.');
      }
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid New Relic issue checkpoint.'
            );
      if (saved && (saved.region !== region || saved.accountId !== accountId)) {
        throw createApiServiceError(
          'The New Relic issue checkpoint belongs to a different account.'
        );
      }
      const now = Date.now();
      if (!saved) return { events: [], updatedState: { from: now, region, accountId } };
      const to = saved.active?.to ?? Math.min(now - 120_000, saved.from + 3_600_000);
      if (to <= saved.from) return { events: [] };
      const client = new NerdGraphClient({
        token: ctx.auth.token,
        region,
        accountId: `${accountId}`
      });
      const events = new Map<
        string,
        { payload: z.infer<typeof payloadSchema>; idempotencyKey: string }
      >();
      let cursor = saved.active?.cursor ?? '';
      let pages = saved.active?.pages ?? 0;
      for (let count = 0; count < 10; count++) {
        const result = parseWithServiceError(
          response,
          await client.listIssueEvents({
            startTime: Math.max(0, saved.from - 1),
            endTime: to,
            cursor
          }),
          'Invalid New Relic issue event response.'
        );
        for (const record of result.issues) {
          if (!record.accountIds.includes(accountId)) {
            throw createApiServiceError(
              'New Relic returned an issue event for a different account.'
            );
          }
          if (
            record.eventType !== 'STATE_CHANGE' ||
            (record.state !== 'ACTIVATED' && record.state !== 'CLOSED')
          )
            continue;
          if (record.updatedAt < saved.from || record.updatedAt >= to) continue;
          const payload: z.infer<typeof payloadSchema> = {
            region,
            accountId,
            issueId: record.issueId,
            title: record.title[0]?.slice(0, 1000),
            priority: record.priority,
            state: record.state,
            changedAt: record.updatedAt
          };
          const key = eventId(payload);
          events.set(key, { payload, idempotencyKey: key });
        }
        const next = result.nextCursor;
        if (!next)
          return {
            events: [...events.values()],
            updatedState: { region, accountId, from: to }
          };
        if (next === cursor || ++pages >= 100) {
          throw createApiServiceError(
            'New Relic issue pagination could not be completed safely.'
          );
        }
        cursor = next;
      }
      return {
        events: [...events.values()],
        updatedState: { ...saved, active: { to, cursor, pages } }
      };
    }
  })
  .build();

const issueTrigger = (state: 'ACTIVATED' | 'CLOSED', key: string, name: string) =>
  SlateTrigger.create(spec, {
    key,
    name,
    description: `Fires when an alert issue is ${state.toLowerCase()} in New Relic.`
  })
    .triggerGroup(issueEvents)
    .input(payloadSchema)
    .output(output)
    .eventAttributes(['accountId', 'issueId', 'priority'])
    .matches(value => {
      const parsed = payloadSchema.safeParse(value);
      return parsed.success && parsed.data.state === state;
    })
    .map(async ({ input }) => ({
      type: `issue.${state.toLowerCase()}`,
      id: eventId(input),
      output: output.parse(input)
    }))
    .build();

export const issueActivated = issueTrigger(
  'ACTIVATED',
  'issue_activated',
  'Alert Issue Activated'
);
export const issueClosed = issueTrigger('CLOSED', 'issue_closed', 'Alert Issue Closed');
