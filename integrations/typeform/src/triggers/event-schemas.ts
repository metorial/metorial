import { z } from 'zod';

export const formIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
export const typeformEventTypes = ['form_response', 'form_response_partial'] as const;
export const typeformEnvelopeSchema = z.object({
  event_id: z.string().min(1),
  event_type: z.string().min(1)
});
const answerSchema = z.looseObject({
  type: z.string(),
  field: z.looseObject({ id: z.string(), type: z.string(), ref: z.string().optional() })
});
export const typeformEventSchema = typeformEnvelopeSchema.extend({
  event_type: z.enum(typeformEventTypes),
  form_response: z.looseObject({
    form_id: formIdSchema,
    token: z.string().min(1),
    submitted_at: z.iso.datetime({ offset: true }).nullish(),
    staged_at: z.iso.datetime({ offset: true }).nullish(),
    landed_at: z.iso.datetime({ offset: true }).nullish(),
    response_url: z.url().nullish(),
    definition: z.looseObject({ title: z.string().optional() }).optional(),
    answers: z.array(answerSchema).nullish()
  })
});
export const typeformOutputSchema = z.object({
  eventId: z.string(),
  formId: formIdSchema,
  responseId: z.string(),
  formTitle: z.string().optional(),
  submittedAt: z.string().nullish(),
  stagedAt: z.string().nullish(),
  landedAt: z.string().nullish(),
  responseUrl: z.string().nullish(),
  answers: z.array(answerSchema),
  response: typeformEventSchema.shape.form_response
});
