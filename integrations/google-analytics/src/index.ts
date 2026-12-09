import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  auditDataAccess,
  getMetadata,
  listAccountsAndProperties,
  manageAudiences,
  manageCustomDimensions,
  manageCustomMetrics,
  manageDataStreams,
  manageKeyEvents,
  runFunnelReport,
  runRealtimeReport,
  runReport,
  sendEvents,
  validateEvents
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    runReport,
    runRealtimeReport,
    runFunnelReport,
    sendEvents,
    validateEvents,
    getMetadata,
    listAccountsAndProperties,
    manageDataStreams,
    manageCustomDimensions,
    manageCustomMetrics,
    manageKeyEvents,
    manageAudiences,
    auditDataAccess
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://analyticsadmin.googleapis.com/v1beta/accounts',
          expectStatus: [401]
        }
      ]
    })
  }
});
