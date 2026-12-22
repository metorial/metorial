import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const pageSize = 50;
const maxPages = 10;
const eventSchema = z.object({
  newsletterEmailId: z.string(),
  subject: z.string(),
  sentAt: z.string()
});
const stateSchema = z.object({ connection: z.string(), seen: z.array(z.string()) });

export const newsletterEmails = triggerGroup(spec, {
  key: 'newsletter_emails',
  name: 'Newsletter Emails',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Goodbits checkpoint is invalid.'
            );
      const connection = seenEntryKey(ctx.auth.token);
      // A replaced API token starts a new baseline instead of failing every later poll.
      const state = saved?.connection === connection ? saved : null;
      const client = new Client(ctx.auth);
      const known = new Set(state?.seen);
      const fresh: z.infer<typeof eventSchema>[] = [];
      for (let page = 0; page < maxPages; page++) {
        let emails: z.infer<typeof eventSchema>[];
        try {
          emails = (await client.listSentEmails({ offset: page * pageSize, limit: pageSize }))
            .emails;
        } catch (error) {
          // Goodbits answers 404 when a newsletter has no sent emails.
          if (page > 0 || getUpstreamErrorStatus(error) !== 404) throw error;
          emails = [];
        }
        const unseen = emails.filter(email => !known.has(email.newsletterEmailId));
        fresh.push(...unseen);
        // Newest first: a page with a known email reaches the previous checkpoint.
        if (!state || unseen.length < emails.length || emails.length < pageSize) {
          return {
            events: state
              ? fresh
                  .reverse()
                  .map(payload => ({ payload, idempotencyKey: payload.newsletterEmailId }))
              : [],
            updatedState: {
              connection,
              seen: [
                ...new Set([
                  ...(state ? fresh : emails).map(email => email.newsletterEmailId),
                  ...known
                ])
              ].slice(0, 500)
            }
          };
        }
      }
      throw createApiServiceError(
        'Goodbits returned more new emails than one check can read.'
      );
    }
  })
  .build();

export const newsletterEmailSent = SlateTrigger.create(spec, {
  key: 'newsletter_email_sent',
  name: 'Newsletter Email Sent'
})
  .triggerGroup(newsletterEmails)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['newsletterEmailId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'newsletter_email.sent',
    id: input.newsletterEmailId,
    output: input
  }))
  .build();
