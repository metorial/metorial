import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const output = z.object({
  testimonialId: z.string().describe('Testimonial ID'),
  name: z.string().optional().describe('Reviewer name'),
  email: z.string().optional().describe('Reviewer email'),
  company: z.string().optional().describe('Reviewer company'),
  position: z.string().optional().describe('Reviewer position'),
  location: z.string().optional().describe('Reviewer location'),
  comments: z.string().optional().describe('Testimonial text'),
  rating: z.number().optional().describe('Rating from 1 to 5'),
  propertyId: z.string().optional().describe('Property ID'),
  approved: z.number().optional().describe('0 unapproved, 1 approved, 2 rejected'),
  featured: z.number().optional().describe('1 when featured'),
  tags: z.array(z.string()).optional().describe('Tag IDs'),
  added: z.number().optional().describe('Time added, in milliseconds since the Unix epoch')
});

const stateSchema = z.object({
  connection: z.string(),
  seen: z.array(z.string())
});

export const testimonialEvents = triggerGroup(spec, {
  key: 'testimonial_events',
  name: 'Testimonial Events',
  eventSchema: output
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
              'The saved Endorsal testimonial checkpoint is invalid.'
            );
      const connection = seenEntryKey(ctx.auth.token);
      // A replaced API key starts a new baseline instead of failing every later poll.
      const state = saved?.connection === connection ? saved : null;
      const { data } = await new Client(ctx.auth).listTestimonials();
      if (data.length > 20_000)
        throw createApiServiceError('Too many Endorsal testimonials to track.');
      const seen = new Set(state?.seen);
      return {
        events: state
          ? data
              .filter(item => !seen.has(item._id))
              .map(({ _id, property, ...item }) => ({
                idempotencyKey: _id,
                payload: parseWithServiceError(
                  output,
                  { ...item, testimonialId: _id, propertyId: property },
                  'Endorsal returned an invalid testimonial.'
                )
              }))
          : [],
        updatedState: { connection, seen: data.map(item => item._id) }
      };
    }
  })
  .build();

export const testimonialReceived = SlateTrigger.create(spec, {
  key: 'testimonial_received',
  name: 'Testimonial Received',
  description: 'A new testimonial appeared in the Endorsal property.'
})
  .triggerGroup(testimonialEvents)
  .input(output)
  .output(output)
  .eventAttributes(['testimonialId', 'rating'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'testimonial.received',
    id: input.testimonialId,
    output: input
  }))
  .build();
