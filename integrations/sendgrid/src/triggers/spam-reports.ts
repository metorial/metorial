import { createHash } from 'node:crypto';
import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const seconds = z.number().int().nonnegative().max(253402300799);
const identitySchema = z.object({
  accountId: z.number().int().positive(),
  region: z.enum(['global', 'eu'])
});
const report = z.object({
  created: seconds,
  email: z.string().min(1)
});
const pageSize = 500;
const page = z.array(report).max(pageSize);
const eventSchema = identitySchema.extend({ report });
const stateSchema = identitySchema.extend({ through: seconds });
const output = z.object({ recipient: z.string(), reportedAt: z.string() });
const key = (payload: z.infer<typeof eventSchema>) => {
  const { accountId, region, report } = payload;
  const recordId = createHash('sha256')
    .update(JSON.stringify([report.created, report.email]))
    .digest('hex');
  return `sendgrid:${region}:${accountId}:spam:${recordId}`;
};
const account = async (client: Client, region: z.infer<typeof identitySchema>['region']) => {
  const current = await client.getAccountUsername();
  const result = identitySchema.safeParse({ accountId: current?.user_id, region });
  if (!result.success)
    throw createApiServiceError('SendGrid did not return a valid account ID.');
  return result.data;
};

// https://www.twilio.com/docs/sendgrid/api-reference/spam-reports-api/retrieve-all-spam-reports
export const spamReportEvents = triggerGroup(spec, {
  key: 'spam_report_events',
  name: 'Spam Reports',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { region } = ctx.config;
      const client = new Client({ token: ctx.auth.token, region });
      const identity = await account(client, region);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state === null) {
        await client.listSpamReports(now, now, 1);
        return { events: [], updatedState: { ...identity, through: now } };
      }
      const state = stateSchema.safeParse(ctx.input.state);
      if (
        !state.success ||
        state.data.accountId !== identity.accountId ||
        state.data.region !== region
      ) {
        throw createApiServiceError(
          'Saved SendGrid spam report checkpoint does not match the connection.'
        );
      }
      let through = state.data.through;
      let width = 900;
      const fence = now - 120;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let reads = 0; through < fence && reads < 12; reads++) {
        const first = through + 1;
        const last = Math.min(through + width, fence);
        const results = page.safeParse(await client.listSpamReports(first, last, pageSize));
        if (!results.success)
          throw createApiServiceError('SendGrid returned an invalid spam report page.');
        // A full page may be truncated. Use smaller inclusive time ranges
        // instead of relying on undocumented offset ordering over live data.
        if (results.data.length === pageSize) {
          if (first === last) {
            if (through !== state.data.through) break;
            throw createApiServiceError(
              'Too many SendGrid spam reports to safely scan this second.'
            );
          }
          width = Math.floor((last - first + 1) / 2);
          continue;
        }
        const seen = new Set<string>();
        for (const entry of results.data) {
          if (entry.created < first || entry.created > last) {
            throw createApiServiceError(
              'SendGrid returned a spam report outside the requested range.'
            );
          }
          const payload = { ...identity, report: entry };
          const idempotencyKey = key(payload);
          if (seen.has(idempotencyKey)) continue;
          seen.add(idempotencyKey);
          events.push({ payload, idempotencyKey });
        }
        through = last;
        if (events.length >= pageSize) break;
      }
      return { events, updatedState: { ...identity, through } };
    }
  })
  .routingMatchers(async ctx => [
    await account(
      new Client({ token: ctx.auth.token, region: ctx.config.region }),
      ctx.config.region
    )
  ])
  .build();

export const emailReportedAsSpam = SlateTrigger.create(spec, {
  key: 'email_reported_as_spam',
  name: 'Email Reported as Spam'
})
  .triggerGroup(spamReportEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['recipient'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'email.reported_as_spam',
    id: key(ctx.input),
    output: {
      recipient: ctx.input.report.email,
      reportedAt: new Date(ctx.input.report.created * 1000).toISOString()
    }
  }))
  .build();
