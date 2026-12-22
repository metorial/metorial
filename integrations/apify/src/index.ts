import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  abortRun,
  buildActor,
  getAccount,
  getDatasetItems,
  getRun,
  listActors,
  listRuns,
  manageActor,
  manageActorVersion,
  manageDataset,
  manageKeyValueStore,
  manageRequestQueue,
  manageRun,
  manageSchedule,
  manageTask,
  manageWebhook,
  pushDatasetItems,
  runActor,
  searchStoreActors
} from './tools';
import { actorRunEvents, actorRunFinished } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    getAccount,
    searchStoreActors,
    runActor,
    getRun,
    listActors,
    manageActor,
    manageActorVersion,
    listRuns,
    abortRun,
    manageRun,
    manageTask,
    manageDataset,
    getDatasetItems,
    pushDatasetItems,
    manageKeyValueStore,
    manageRequestQueue,
    manageSchedule,
    buildActor,
    manageWebhook
  ],
  triggerGroups: [actorRunEvents],
  triggers: [actorRunFinished],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.apify.com/v2/store?limit=1',
          expectStatus: [200],
          bodyIncludes: '"total"'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.apify.com/v2/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.apify.com/api/v2/status.json'
      }
    })
  }
});
