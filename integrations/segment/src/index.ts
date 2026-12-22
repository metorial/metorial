import { createPublicHealthCheck, Slate } from 'slates';
import { toolCategories } from './categories';
import { spec } from './spec';
import {
  aliasUser,
  batchEvents,
  browseCatalog,
  createRegulation,
  getSource,
  getUsage,
  groupUser,
  identifyUser,
  listAuditEvents,
  listDestinations,
  listSources,
  listTrackingPlans,
  listWarehouses,
  manageDestination,
  manageDestinationFilter,
  manageDestinationSubscription,
  manageFunction,
  manageReverseEtl,
  manageSource,
  manageSourceWriteKey,
  manageTrackingPlan,
  manageTransformation,
  manageWarehouse,
  pageScreen,
  trackEvent
} from './tools';
import { auditEventRecorded, auditTrail } from './triggers/audit-trail';
export let provider = Slate.create({
  spec,
  tools: [
    manageSource,
    listSources,
    getSource,
    manageDestination,
    listDestinations,
    manageDestinationFilter,
    manageDestinationSubscription,
    trackEvent,
    identifyUser,
    pageScreen,
    groupUser,
    aliasUser,
    batchEvents,
    manageTrackingPlan,
    listTrackingPlans,
    manageWarehouse,
    listWarehouses,
    manageSourceWriteKey,
    manageTransformation,
    manageFunction,
    manageReverseEtl,
    browseCatalog,
    createRegulation,
    getUsage,
    listAuditEvents
  ],
  toolCategories,
  triggerGroups: [auditTrail],
  triggers: [auditEventRecorded],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.segmentapis.com/workspace',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.segment.com/api/v2/status.json'
      }
    })
  }
});
