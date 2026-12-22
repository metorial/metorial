import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createAsset,
  createEntry,
  downloadAsset,
  getAsset,
  getCurrentUser,
  getEntry,
  listContentTypes,
  listEnvironments,
  listLocales,
  listSpaces,
  manageAssetLifecycle,
  manageContentType,
  manageEntryLifecycle,
  manageRelease,
  manageTags,
  scheduleAction,
  searchAssets,
  searchEntries,
  syncContent,
  updateEntry
} from './tools';
import { contentEvents, contentTriggers } from './triggers/content-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    listSpaces,
    downloadAsset,
    searchEntries,
    getEntry,
    createEntry,
    updateEntry,
    manageEntryLifecycle,
    searchAssets,
    getAsset,
    createAsset,
    manageAssetLifecycle,
    listContentTypes,
    manageContentType,
    manageTags,
    listLocales,
    listEnvironments,
    syncContent,
    scheduleAction,
    manageRelease
  ],
  triggerGroups: [contentEvents],
  triggers: contentTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.contentful.com/',
          expectStatus: [200],
          bodyIncludes: 'welcome'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.contentful.com/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.contentfulstatus.com/api/v2/status.json'
      }
    })
  }
});
