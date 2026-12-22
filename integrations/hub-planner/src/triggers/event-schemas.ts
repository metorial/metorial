import { z } from 'zod';

export const topics = z.enum([
  'project.update',
  'resource.update',
  'booking.create',
  'booking.update',
  'booking.delete',
  'booking.delete.multiple',
  'timeEntry.create',
  'timeEntry.update',
  'timeEntry.delete'
]);
export const record = z.object({ event: z.string().min(1) }).passthrough();
export const eventSchema = z.object({
  event: topics,
  entityId: z.string().min(1),
  projectId: z.string().min(1).optional(),
  resourceId: z.string().min(1).optional(),
  companyId: z.string().min(1),
  deliveryId: z.string().min(1),
  payload: record
});

export const familyKey = (event: z.infer<typeof topics>) => {
  if (event === 'project.update') return 'project_changed';
  if (event === 'resource.update') return 'resource_changed';
  if (event.startsWith('booking.')) return 'booking_events';
  return 'time_entry_events';
};
