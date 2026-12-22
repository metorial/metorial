import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addAsset,
  buildRenderUrl,
  createSource,
  downloadAsset,
  generateSignedUrl,
  getAsset,
  getFileUrl,
  getReports,
  getSource,
  listAssets,
  listSources,
  purgeCache,
  refreshAsset,
  updateAsset,
  updateSource
} from './tools';
import { assetEvents, assetTriggers } from './triggers/assets';

export const provider = Slate.create({
  spec,
  tools: [
    listSources,
    getSource,
    createSource,
    updateSource,
    listAssets,
    getAsset,
    updateAsset,
    refreshAsset,
    purgeCache,
    getReports,
    generateSignedUrl,
    buildRenderUrl,
    addAsset,
    downloadAsset,
    getFileUrl
  ],
  triggerGroups: [assetEvents],
  triggers: assetTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.imgix.com/api/v1/sources',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.imgix.com/api/v2/status.json'
      }
    })
  }
});
