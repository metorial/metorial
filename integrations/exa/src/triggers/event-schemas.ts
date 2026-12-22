import { z } from 'zod';

export const families = [
  {
    key: 'webset_events',
    name: 'Webset Lifecycle',
    events: ['webset.created', 'webset.deleted', 'webset.paused', 'webset.idle']
  },
  {
    key: 'webset_search_events',
    name: 'Webset Search Lifecycle',
    events: [
      'webset.search.created',
      'webset.search.canceled',
      'webset.search.completed',
      'webset.search.updated'
    ]
  },
  {
    key: 'webset_item_events',
    name: 'Webset Item Events',
    events: ['webset.item.created', 'webset.item.enriched']
  },
  {
    key: 'webset_import_events',
    name: 'Webset Import Lifecycle',
    events: ['import.created', 'import.completed']
  },
  {
    key: 'webset_monitor_events',
    name: 'Webset Monitor Lifecycle',
    events: [
      'monitor.created',
      'monitor.updated',
      'monitor.deleted',
      'monitor.run.created',
      'monitor.run.completed'
    ]
  },
  {
    key: 'webset_export_events',
    name: 'Webset Export Lifecycle',
    events: ['webset.export.created', 'webset.export.completed']
  }
];

export const subscribedEvents = families.flatMap(family => family.events);

const resourceSchema = z
  .object({
    id: z.string().min(1),
    object: z.string().min(1)
  })
  .passthrough();

export const eventSchema = z.object({
  id: z.string().min(1),
  object: z.literal('event'),
  type: z.string().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  data: resourceSchema
});

export const outputSchema = z.object({
  eventId: eventSchema.shape.id,
  eventType: eventSchema.shape.type,
  createdAt: eventSchema.shape.createdAt,
  resourceId: resourceSchema.shape.id,
  resourceType: resourceSchema.shape.object,
  resource: resourceSchema
});
