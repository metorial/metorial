import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createAnnotation,
  createEvent,
  createOrUpdateUser,
  deleteUser,
  exportSegment,
  generateSessionContext,
  getOperationStatus,
  getOrganizationQuotas,
  getSegment,
  getSessionEvents,
  getUser,
  listSegments,
  listSessions,
  listUsers,
  listWebhookEndpoints,
  manageWebhookEndpoint
} from './tools';
import { noteCreated, systemEvents } from './triggers/system-events';
export let provider = Slate.create({
  spec,
  tools: [
    createOrUpdateUser,
    getUser,
    listUsers,
    deleteUser,
    createEvent,
    listSessions,
    getSessionEvents,
    generateSessionContext,
    getOrganizationQuotas,
    listSegments,
    getSegment,
    exportSegment,
    getOperationStatus,
    createAnnotation,
    manageWebhookEndpoint,
    listWebhookEndpoints
  ],
  triggerGroups: [systemEvents],
  triggers: [noteCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.fullstory.com/v2/users',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.fullstory.com/api/v2/status.json'
      }
    })
  }
});
