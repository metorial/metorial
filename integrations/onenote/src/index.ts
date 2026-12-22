import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  copyContent,
  createNotebook,
  createPage,
  createSection,
  createSectionGroup,
  deletePage,
  getNotebook,
  getPage,
  listNotebooks,
  listPages,
  listSectionGroups,
  listSections,
  searchPages,
  updatePageContent
} from './tools';
import { pageChanged, pageEvents } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    listNotebooks,
    getNotebook,
    createNotebook,
    listSections,
    createSection,
    listSectionGroups,
    createSectionGroup,
    listPages,
    getPage,
    createPage,
    updatePageContent,
    deletePage,
    searchPages,
    copyContent
  ],
  triggerGroups: [pageEvents],
  triggers: [pageChanged],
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
