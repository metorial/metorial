import { toolCategory } from 'slates';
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

export let toolCategories = [
  toolCategory({
    key: 'tracking',
    name: 'Tracking API',
    description:
      'Send Identify, Track, Page, Screen, Group, and Alias calls to a source with its write key.',
    tools: [identifyUser, trackEvent, pageScreen, groupUser, aliasUser, batchEvents]
  }),
  toolCategory({
    key: 'workspace',
    name: 'Workspace Management',
    description:
      'Manage sources, destinations, warehouses, tracking plans, transformations, functions, reverse ETL, privacy regulations, usage, and audit events in the workspace.',
    tools: [
      manageSource,
      listSources,
      getSource,
      manageSourceWriteKey,
      manageDestination,
      listDestinations,
      manageDestinationFilter,
      manageDestinationSubscription,
      manageWarehouse,
      listWarehouses,
      manageTrackingPlan,
      listTrackingPlans,
      manageTransformation,
      manageFunction,
      manageReverseEtl,
      browseCatalog,
      createRegulation,
      getUsage,
      listAuditEvents
    ]
  })
];
