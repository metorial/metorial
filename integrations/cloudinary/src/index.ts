import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  deleteAssets,
  downloadAsset,
  getAsset,
  getEnvironmentContext,
  getUsage,
  listAssets,
  manageFolders,
  manageTags,
  searchAssets,
  updateAsset,
  uploadAsset
} from './tools';
import { assetCreated, assetEvents } from './triggers/assets';
export let provider = Slate.create({
  spec,
  tools: [
    uploadAsset,
    searchAssets,
    getAsset,
    updateAsset,
    deleteAssets,
    manageTags,
    listAssets,
    manageFolders,
    getUsage,
    getEnvironmentContext,
    downloadAsset
  ],
  triggerGroups: [assetEvents],
  triggers: [assetCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.cloudinary.com/v1_1/demo/resources/image',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.cloudinary.com/api/v2/status.json'
      }
    })
  }
});
