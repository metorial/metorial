import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { docusignServiceError } from '../lib/errors';
import { spec } from '../spec';

const type = 'envelope.completed';
const identity = z.object({
  accountId: z.string().min(1),
  environment: z.enum(['demo', 'production']),
  baseUri: z.string().min(1)
});
const ms = z.number().int().nonnegative();
const checkpoint = identity.extend({
  from: ms,
  scan: z.object({ to: ms, offset: ms }).nullable()
});
const providerPage = z.object({
  envelopes: z
    .array(
      z.object({
        envelopeId: z.string().min(1),
        status: z.string(),
        completedDateTime: z.iso.datetime({ offset: true }).nullish(),
        emailSubject: z.string().optional()
      })
    )
    .max(1000)
    .optional(),
  resultSetSize: z.string().regex(/^\d+$/),
  endPosition: z
    .string()
    .regex(/^-?\d+$/)
    .optional(),
  nextUri: z.string().nullish()
});
const eventSchema = identity.extend({
  type: z.literal(type),
  envelopeId: z.string().min(1),
  completedAt: z.iso.datetime({ offset: true }),
  emailSubject: z.string().nullable()
});
const output = eventSchema.omit({ type: true, baseUri: true });
const eventId = (e: z.infer<typeof eventSchema>) =>
  JSON.stringify([e.environment, e.accountId, e.envelopeId, Date.parse(e.completedAt)]);
const sameAccount = (a: z.infer<typeof identity>, b: z.infer<typeof identity>) =>
  a.accountId === b.accountId && a.environment === b.environment && a.baseUri === b.baseUri;

export const envelopeEvents = triggerGroup(spec, {
  key: 'envelope_events',
  name: 'Envelope Events',
  description: 'Completed envelopes visible to the connected Docusign account.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const account = parseWithServiceError(
        identity,
        ctx.auth,
        'Docusign did not identify the connected account.'
      );
      if (ctx.input.state == null) {
        return { events: [], updatedState: { ...account, from: Date.now(), scan: null } };
      }
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid Docusign envelope checkpoint.'
      );
      if (!sameAccount(account, saved))
        throw docusignServiceError('The Docusign checkpoint belongs to a different account.');
      const to = saved.scan?.to ?? Math.min(Date.now() - 120_000, saved.from + 86_400_000);
      if (to <= saved.from) return { events: [] };
      let offset = saved.scan?.offset ?? 0;
      const client = new Client(ctx.auth);
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();
      for (let page = 0; page < 3; page++) {
        const result = parseWithServiceError(
          providerPage,
          await client.listEnvelopes({
            fromDate: new Date(saved.from).toISOString(),
            toDate: new Date(to).toISOString(),
            fromToStatus: 'Completed',
            order: 'asc',
            orderBy: 'completed',
            count: '1000',
            startPosition: String(offset)
          }),
          'Docusign returned an invalid envelope status page.'
        );
        const rows = result.envelopes ?? [];
        if (Number(result.resultSetSize) !== rows.length) {
          throw docusignServiceError('Docusign returned an incomplete envelope status page.');
        }
        for (const row of rows) {
          if (!row.completedDateTime) {
            if (row.status === 'completed')
              throw docusignServiceError(
                'Docusign omitted the envelope completion timestamp.'
              );
            continue;
          }
          const time = Date.parse(row.completedDateTime);
          if (time <= saved.from || time > to) continue;
          const payload: z.infer<typeof eventSchema> = {
            ...account,
            type,
            envelopeId: row.envelopeId,
            completedAt: row.completedDateTime,
            emailSubject: row.emailSubject ?? null
          };
          const idempotencyKey = eventId(payload);
          events.set(idempotencyKey, { payload, idempotencyKey });
        }
        if (!result.nextUri) {
          return {
            events: [...events.values()],
            updatedState: { ...account, from: to, scan: null }
          };
        }
        // Use the documented continuation index without trusting a provider URL as a request target.
        const nextOffset = Number(result.endPosition) + 1;
        if (
          !rows.length ||
          !Number.isSafeInteger(nextOffset) ||
          nextOffset !== offset + rows.length
        ) {
          throw docusignServiceError('Docusign returned an invalid envelope continuation.');
        }
        offset = nextOffset;
      }
      return {
        events: [...events.values()],
        updatedState: { ...account, from: saved.from, scan: { to, offset } }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    parseWithServiceError(identity, auth, 'Docusign did not identify the connected account.')
  ])
  .build();

export const envelopeCompleted = SlateTrigger.create(spec, {
  key: 'envelope_completed',
  name: 'Envelope Completed'
})
  .triggerGroup(envelopeEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['accountId', 'envelopeId', 'environment'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type,
    id: eventId(input),
    output: {
      accountId: input.accountId,
      environment: input.environment,
      envelopeId: input.envelopeId,
      completedAt: input.completedAt,
      emailSubject: input.emailSubject
    }
  }))
  .build();
