import {
  createApiServiceError,
  parseWithServiceError,
  rememberPageToken,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const environmentSchema = z.enum(['production', 'sandbox']);
const timestamp = z.number().int().nonnegative();
const checkpoint = z.object({
  environment: environmentSchema,
  through: timestamp,
  pending: z
    .object({
      until: timestamp,
      offset: z.string().min(1),
      recentOffsets: z.array(z.string()).max(40)
    })
    .optional()
});
const incoming = z.object({
  id: z.uuid(),
  contact: z.uuid(),
  name: z.string().nullish(),
  stage: z.string().min(1).nullish(),
  createdAt: timestamp
});
const page = z.object({
  data: z.array(incoming),
  hasNext: z.boolean(),
  next: z.string().min(1).nullish()
});
const output = z.object({
  opportunityId: z.uuid(),
  contactId: z.uuid(),
  candidateName: z.string().nullish(),
  stageId: z.string().nullish(),
  createdAt: timestamp,
  environment: environmentSchema
});
const event = output.extend({ type: z.literal('opportunity.created') });

export const opportunityEvents = triggerGroup(spec, {
  key: 'opportunity_events',
  name: 'Opportunity Events',
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const environment = ctx.auth.environment ?? 'production';
      const state: z.infer<typeof checkpoint> =
        ctx.input.state == null
          ? { environment, through: Date.now() }
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid saved Lever opportunity checkpoint.'
            );
      if (state.environment !== environment)
        throw createApiServiceError(
          'The Lever environment changed. Recreate the callback for the new environment.'
        );
      const through =
        state.pending?.until ?? Math.min(Date.now() - 120_000, state.through + 86_400_000);
      if (state.pending && through <= state.through)
        throw createApiServiceError('The saved Lever window has an invalid time boundary.');
      if (through <= state.through) return { events: [], updatedState: state };
      const client = new Client(ctx.auth);
      const pages = new Set(state.pending?.recentOffsets);
      const opportunities = new Map<string, z.infer<typeof event>>();
      const events = () =>
        [...opportunities.values()].map(payload => ({
          payload,
          idempotencyKey: payload.opportunityId
        }));
      let offset = state.pending?.offset;
      if (offset) pages.add(offset);
      for (let count = 0; count < 20; count++) {
        const result = parseWithServiceError(
          page,
          await client.listOpportunities({
            created_at_start: state.through + 1,
            created_at_end: through,
            limit: 100,
            offset
          }),
          'Lever returned an invalid opportunity page.'
        );
        for (const opportunity of result.data) {
          if (opportunity.createdAt <= state.through || opportunity.createdAt > through)
            continue;
          opportunities.set(opportunity.id, {
            type: 'opportunity.created',
            opportunityId: opportunity.id,
            contactId: opportunity.contact,
            candidateName: opportunity.name,
            stageId: opportunity.stage,
            createdAt: opportunity.createdAt,
            environment
          });
        }
        if (!result.hasNext)
          return {
            events: events(),
            updatedState: { environment, through }
          };
        if (!result.next || !rememberPageToken(pages, result.next))
          throw createApiServiceError('Lever did not return a new opportunity page token.');
        offset = result.next;
      }
      if (!offset)
        throw createApiServiceError('Lever did not return an opportunity page token.');
      return {
        events: events(),
        updatedState: {
          environment,
          through: state.through,
          pending: { until: through, offset, recentOffsets: [...pages].slice(-40) }
        }
      };
    }
  })
  // Polling is scoped to the connection; Lever does not expose an account ID in this auth state.
  .routingMatchers(async ctx => [{ environment: ctx.auth.environment ?? 'production' }])
  .build();

export const opportunityCreated = SlateTrigger.create(spec, {
  key: 'opportunity_created',
  name: 'Opportunity Created'
})
  .triggerGroup(opportunityEvents)
  .input(event)
  .output(output)
  .eventAttributes(['opportunityId', 'contactId', 'stageId', 'environment'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: output.opportunityId, output }))
  .build();
