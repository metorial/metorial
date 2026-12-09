import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  appendToBlob,
  copyBlob,
  createSnapshot,
  deleteBlob,
  downloadBlob,
  getBlobProperties,
  getContainerProperties,
  listBlobs,
  listContainers,
  manageContainer,
  manageLease,
  setBlobTier,
  setContainerMetadata,
  updateBlobProperties,
  uploadBlob
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    listContainers,
    manageContainer,
    getContainerProperties,
    setContainerMetadata,
    listBlobs,
    uploadBlob,
    downloadBlob,
    deleteBlob,
    getBlobProperties,
    updateBlobProperties,
    copyBlob,
    setBlobTier,
    createSnapshot,
    manageLease,
    appendToBlob
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://management.azure.com/subscriptions?api-version=2020-01-01',
          expectStatus: [401],
          bodyIncludes: 'AuthenticationFailed'
        }
      ]
    })
  }
});
