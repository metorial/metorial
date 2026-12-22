import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  getFirebaseApps,
  getRemoteConfig,
  listUsers,
  lookupUser,
  manageFirestoreDocument,
  manageRealtimeData,
  manageStorage,
  manageTopicSubscriptions,
  manageUser,
  queryFirestore,
  sendFcmMessage,
  updateRemoteConfig
} from './tools';
import { triggerGroups, triggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    manageFirestoreDocument,
    queryFirestore,
    manageRealtimeData,
    manageUser,
    listUsers,
    lookupUser,
    sendFcmMessage,
    manageTopicSubscriptions,
    getRemoteConfig,
    updateRemoteConfig,
    manageStorage,
    getFirebaseApps
  ],
  triggerGroups,
  triggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://firebase.googleapis.com/v1beta1/projects',
          expectStatus: [401]
        }
      ]
    })
  }
});
