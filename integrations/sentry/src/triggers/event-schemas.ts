import { z } from 'zod';

export const identifier = z.string().regex(/^[0-9]{1,20}$/);
export const hookIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
export const regionSchema = z.enum(['us', 'de']);
export const targetSchema = z.object({
  region: regionSchema,
  organizationId: identifier,
  projectId: identifier
});
export const registrationSchema = targetSchema.extend({
  hookId: hookIdSchema,
  signingSecret: z.string().min(1).max(512)
});
export const outputSchema = z.object({
  organizationId: identifier,
  projectId: identifier,
  projectSlug: z.string().min(1),
  projectName: z.string().optional(),
  issueId: identifier,
  shortId: z.string().optional(),
  issueTitle: z.string().optional(),
  issueUrl: z.url(),
  eventId: z.string().regex(/^[a-f0-9]{32}$/),
  eventUrl: z.url(),
  dateCreated: z.iso.datetime({ offset: true }),
  platform: z.string().nullish()
});
export const eventSchema = outputSchema.extend({
  type: z.literal('event.created'),
  region: regionSchema
});
export const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.region}:${event.organizationId}:${event.projectId}:${event.eventId}:${event.issueId}`;

// Project service hooks use a different v0 envelope from Sentry app webhooks:
// https://github.com/getsentry/sentry/blob/ab5f24687319a7abb9d0b23378feb3a7e0b00254/src/sentry/sentry_apps/tasks/service_hooks.py
// The event serializer sends `dateCreated` for error events only. Transaction
// events (performance issues) carry the same instant as epoch `endTimestamp`:
// https://github.com/getsentry/sentry/blob/master/src/sentry/api/serializers/models/event.py
export const deliverySchema = z.object({
  project: z.object({ slug: z.string().min(1), name: z.string().optional() }),
  group: z.object({
    id: identifier,
    project: z.object({ id: identifier }),
    shortId: z.string().nullish(),
    title: z.string().optional(),
    url: z.url()
  }),
  event: z.object({
    eventID: outputSchema.shape.eventId,
    groupID: identifier,
    projectID: identifier,
    dateCreated: outputSchema.shape.dateCreated.optional(),
    endTimestamp: z.number().nonnegative().max(253402300799).nullish(),
    url: z.url(),
    platform: z.string().nullish()
  })
});
