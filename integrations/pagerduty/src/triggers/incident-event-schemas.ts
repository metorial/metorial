import { z } from 'zod';

export let incidentEventTypes = [
  'incident.triggered',
  'incident.acknowledged',
  'incident.resolved'
] as const;

export let resourceIdSchema = z.string().regex(/^[A-Za-z0-9]{1,64}$/);

export let webhookEnvelopeSchema = z.object({
  event: z.object({
    id: z.string().min(1).max(128),
    event_type: z.string().min(1),
    resource_type: z.string().min(1),
    occurred_at: z.iso.datetime({ offset: true }),
    data: z.record(z.string(), z.unknown())
  })
});

export let incidentEventSchema = webhookEnvelopeSchema.shape.event.extend({
  event_type: z.enum(incidentEventTypes),
  resource_type: z.literal('incident'),
  data: z.object({
    id: resourceIdSchema,
    type: z.literal('incident'),
    service: z.object({ id: resourceIdSchema }),
    title: z.string(),
    status: z.string(),
    html_url: z.url(),
    number: z.number().int().positive(),
    urgency: z.string().optional()
  })
});
