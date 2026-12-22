import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getContentTypes,
  getDrive,
  getFileVersions,
  getSite,
  getSiteUser,
  listSites,
  manageColumns,
  manageFile,
  manageList,
  manageListItems,
  managePermissions,
  search,
  searchDrive
} from './tools';
import { listEvents, listItemChanged, listItemDeleted } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    getSite,
    listSites,
    search,
    searchDrive,
    manageList,
    manageListItems,
    manageFile,
    getDrive,
    getFileVersions,
    getSiteUser,
    managePermissions,
    manageColumns,
    getContentTypes
  ],
  triggerGroups: [listEvents],
  triggers: [listItemChanged, listItemDeleted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://graph.microsoft.com/v1.0/me',
          expectStatus: [401],
          bodyIncludes: 'InvalidAuthenticationToken'
        },
        {
          name: 'identity_service',
          url: 'https://login.microsoftonline.com/common/discovery/v2.0/keys',
          expectStatus: [200],
          bodyIncludes: '"keys"'
        }
      ]
    })
  }
});
