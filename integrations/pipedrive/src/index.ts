import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  convertLeadToDeal,
  getActivities,
  getActivityTypes,
  getDeals,
  getFields,
  getLeads,
  getNotes,
  getOrganizations,
  getPersons,
  getPipelines,
  getProducts,
  getUsers,
  manageActivities,
  manageDealProducts,
  manageDeals,
  manageLeads,
  manageNotes,
  manageOrganizations,
  managePersons,
  managePipelines,
  manageProducts,
  searchPipedrive
} from './tools';
import { dealEvents, dealTriggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    manageDeals.build(),
    getDeals.build(),
    manageLeads.build(),
    getLeads.build(),
    managePersons.build(),
    getPersons.build(),
    manageOrganizations.build(),
    getOrganizations.build(),
    manageActivities.build(),
    getActivities.build(),
    manageProducts.build(),
    getProducts.build(),
    manageNotes.build(),
    getNotes.build(),
    managePipelines.build(),
    getPipelines.build(),
    searchPipedrive.build(),
    manageDealProducts.build(),
    getUsers.build(),
    getFields.build(),
    getActivityTypes.build(),
    convertLeadToDeal.build()
  ],
  triggerGroups: [dealEvents],
  triggers: dealTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.pipedrive.com/v1/users/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
