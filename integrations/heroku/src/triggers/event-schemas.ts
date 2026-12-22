import { z } from 'zod';

export let uuid = z.guid();
export let registrationSchema = z.object({
  appId: uuid,
  webhookId: uuid,
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});

export let envelopeSchema = z.object({
  id: uuid,
  action: z.string(),
  resource: z.string(),
  created_at: z.iso.datetime({ offset: true }),
  data: z.unknown(),
  webhook_metadata: z.object({
    webhook: z.object({ id: uuid }),
    event: z.object({ id: uuid, include: z.string() })
  })
});

let dataSchema = z.object({
  id: uuid,
  app: z.object({ id: uuid }),
  status: z.string().min(1),
  updated_at: z.iso.datetime({ offset: true }),
  slug: z.object({ id: uuid }).nullish()
});

let eventBase = envelopeSchema.extend({ action: z.enum(['create', 'update']) });

export let buildEventSchema = eventBase.extend({
  resource: z.literal('build'),
  data: dataSchema.extend({
    app: z.object({ id: uuid, name: z.string().optional() }),
    release: z.object({ id: uuid }).nullish()
  })
});

export let releaseEventSchema = eventBase.extend({
  resource: z.literal('release'),
  data: dataSchema.extend({
    app: z.object({ id: uuid, name: z.string() }),
    version: z.number().int(),
    description: z.string().nullish(),
    current: z.boolean().optional()
  })
});

export let appEventSchema = z.discriminatedUnion('resource', [
  buildEventSchema,
  releaseEventSchema
]);
