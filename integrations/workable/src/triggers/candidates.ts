import {
  createApiServiceError,
  parseWithServiceError,
  rememberPageToken,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { WorkableClient } from '../lib/client';
import { spec } from '../spec';

const subdomainSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const timestamp = z.number().int().nonnegative();
const pendingWindow = z.object({
  until: timestamp,
  query: z.string().min(1),
  recentQueries: z.array(z.string()).max(40)
});
const checkpoint = z.object({
  subdomain: subdomainSchema,
  through: timestamp,
  pending: pendingWindow.optional()
});
const incoming = z.object({
  id: z.string().min(1),
  name: z.string().nullish(),
  created_at: z.iso.datetime({ offset: true }),
  stage: z.string().nullish(),
  account: z.object({ subdomain: z.string() }),
  job: z.object({ shortcode: z.string(), title: z.string().nullish() }).nullish()
});
const page = z.object({
  candidates: z.array(incoming),
  paging: z.object({ next: z.string().min(1).nullish() }).nullish()
});
const output = z.object({
  candidateId: z.string(),
  accountSubdomain: subdomainSchema,
  candidateName: z.string().nullish(),
  createdAt: z.string(),
  stage: z.string().nullish(),
  jobShortcode: z.string().optional(),
  jobTitle: z.string().nullish()
});
const event = output.extend({ type: z.literal('candidate.created') });
const slug = (value: string) => value.toLowerCase();
const matcher = (subdomain: string) => ({ accountSubdomain: subdomain });
// Account tokens allow 10 requests per 10 seconds; a longer burst would fail every retry.
// https://workable.readme.io/reference/rate-limits
const maxPages = 8;

export const candidateEvents = triggerGroup(spec, {
  key: 'candidate_events',
  name: 'Candidate Events',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const subdomain = parseWithServiceError(
        subdomainSchema,
        slug(ctx.config.subdomain),
        'Invalid Workable account subdomain.'
      );
      const state: z.infer<typeof checkpoint> =
        ctx.input.state == null
          ? { subdomain, through: Date.now() }
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid saved Workable candidate checkpoint.'
            );
      if (state.subdomain !== subdomain)
        throw createApiServiceError(
          'The Workable account changed. Recreate the callback for the new account.'
        );
      // Start without backfill. The delay gives newly indexed candidates time to appear.
      const through =
        state.pending?.until ?? Math.min(Date.now() - 120_000, state.through + 86_400_000);
      if (state.pending && through <= state.through)
        throw createApiServiceError('The saved Workable window has an invalid time boundary.');
      if (through <= state.through) return { events: [], updatedState: state };
      const client = new WorkableClient({ token: ctx.auth.token, subdomain });
      const endpoint = new URL(`https://${subdomain}.workable.com/spi/v3/candidates`);
      // Subtract a second before applying the exact local boundary.
      const since = new Date(state.through - 1000).toISOString();
      let params = new URLSearchParams(
        state.pending?.query ?? { limit: '100', created_after: since }
      );
      const pages = new Set([...(state.pending?.recentQueries ?? []), params.toString()]);
      const candidates = new Map<string, z.infer<typeof event>>();
      const events = () =>
        [...candidates.values()].map(payload => ({
          payload,
          idempotencyKey: payload.candidateId
        }));
      for (let count = 0; count < maxPages; count++) {
        const result = parseWithServiceError(
          page,
          await client.listCandidateEventPage(params),
          'Workable returned an invalid candidate page.'
        );
        for (const candidate of result.candidates) {
          if (slug(candidate.account.subdomain) !== subdomain)
            throw createApiServiceError('Workable returned a candidate from another account.');
          const created = Date.parse(candidate.created_at);
          if (created > state.through && created <= through) {
            candidates.set(candidate.id, {
              type: 'candidate.created',
              candidateId: candidate.id,
              accountSubdomain: subdomain,
              candidateName: candidate.name,
              createdAt: candidate.created_at,
              stage: candidate.stage,
              jobShortcode: candidate.job?.shortcode,
              jobTitle: candidate.job?.title
            });
          }
        }
        // SPI v3 lists candidates in ascending insertion order. Do not chase live arrivals
        // beyond this closed creation window; the next window will read those candidates.
        if (
          !result.paging?.next ||
          result.candidates.some(item => Date.parse(item.created_at) > through)
        ) {
          return {
            events: events(),
            updatedState: { subdomain, through }
          };
        }
        let next: URL;
        try {
          next = new URL(result.paging.next, endpoint);
        } catch {
          throw createApiServiceError(
            'Workable returned an invalid candidate pagination URL.'
          );
        }
        if (
          !(
            (next.origin === endpoint.origin && next.pathname === endpoint.pathname) ||
            (next.origin === 'https://www.workable.com' &&
              next.pathname === `/spi/v3/accounts/${subdomain}/candidates`)
          ) ||
          next.username ||
          next.password ||
          next.hash
        )
          throw createApiServiceError(
            'Workable returned an unexpected candidate pagination URL.'
          );
        params = next.searchParams;
        if (!rememberPageToken(pages, params.toString()))
          throw createApiServiceError('Workable repeated a candidate page.');
      }
      return {
        events: events(),
        updatedState: {
          subdomain,
          through: state.through,
          pending: {
            until: through,
            query: params.toString(),
            recentQueries: [...pages].slice(-40)
          }
        }
      };
    }
  })
  .routingMatchers(async ctx => [matcher(slug(ctx.config.subdomain))])
  .build();

export const candidateCreated = SlateTrigger.create(spec, {
  key: 'candidate_created',
  name: 'Candidate Created'
})
  .triggerGroup(candidateEvents)
  .input(event)
  .output(output)
  .eventAttributes(['candidateId', 'accountSubdomain', 'jobShortcode', 'stage'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: output.candidateId, output }))
  .build();
