import { z } from 'zod';

export let lifecycleOperations = {
  'microsoft.web/sites/start/action': 'started',
  'microsoft.web/sites/stop/action': 'stopped',
  'microsoft.web/sites/restart/action': 'restarted'
} as const;

export let lifecycleEventSchema = z.object({
  eventId: z.uuid(),
  action: z.enum(['started', 'stopped', 'restarted']),
  subscriptionId: z.uuid(),
  resourceGroupName: z.string().min(1),
  appName: z.string().min(1),
  resourceId: z.string().min(1),
  operationName: z.string().min(1),
  eventTimestamp: z.iso.datetime({ offset: true }),
  correlationId: z.string().optional()
});

export type LifecycleEvent = z.infer<typeof lifecycleEventSchema>;

export let lifecycleEventId = ({ subscriptionId, eventId }: LifecycleEvent) =>
  `${subscriptionId.toLowerCase()}:${eventId.toLowerCase()}`;
