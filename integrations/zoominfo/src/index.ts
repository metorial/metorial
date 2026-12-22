import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  complianceCheck,
  enrichCompanies,
  enrichContacts,
  enrichCorporateHierarchy,
  enrichIntent,
  enrichTechnographics,
  getUsage,
  lookupData,
  lookupFields,
  searchCompanies,
  searchContacts,
  searchIntent,
  searchNews,
  searchScoops,
  websightsLookup
} from './tools';
import { contactEvents, contactUpdated } from './triggers/contact-events';
export let provider = Slate.create({
  spec,
  tools: [
    searchContacts,
    searchCompanies,
    enrichContacts,
    enrichCompanies,
    searchIntent,
    enrichIntent,
    searchScoops,
    searchNews,
    websightsLookup,
    getUsage,
    enrichCorporateHierarchy,
    enrichTechnographics,
    complianceCheck,
    lookupData,
    lookupFields
  ],
  triggerGroups: [contactEvents],
  triggers: [contactUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.zoominfo.com/lookup/inputfields/contact/search',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.zoominfo.com/api/v2/status.json'
      }
    })
  }
});
