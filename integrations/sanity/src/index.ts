import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  downloadAsset,
  getCurrentUser,
  getDocument,
  listProjects,
  manageDatasets,
  manageWebhooks,
  mutateDocuments,
  queryDocuments,
  uploadAsset
} from './tools';
import { documentEvents, documentTriggers } from './triggers/documents-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    queryDocuments,
    getDocument,
    mutateDocuments,
    listProjects,
    manageDatasets,
    manageWebhooks,
    uploadAsset,
    getCurrentUser,
    downloadAsset
  ],
  triggerGroups: [documentEvents],
  triggers: documentTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.sanity.io/v2021-06-07/projects',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.sanity.io/api/v2/status.json'
      }
    })
  }
});
