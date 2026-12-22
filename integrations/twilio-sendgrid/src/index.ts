import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addOrUpdateContacts,
  addSuppression,
  authenticateDomain,
  createList,
  createTemplate,
  deleteContacts,
  deleteList,
  deleteTemplate,
  getAuthenticatedDomains,
  getContact,
  getLists,
  getStats,
  getSuppressionGroups,
  getSuppressions,
  getTemplate,
  getTemplates,
  manageEventWebhooks,
  manageListContacts,
  manageScheduledSends,
  manageTemplateVersion,
  removeSuppression,
  searchContacts,
  sendEmail,
  updateList,
  updateTemplate,
  validateDomain,
  validateEmail
} from './tools';
import { emailDelivered, emailDeliveryFailed, emailEvents } from './triggers/email-events';

export let provider = Slate.create({
  spec,
  tools: [
    sendEmail,
    addOrUpdateContacts,
    searchContacts,
    getContact,
    deleteContacts,
    getLists,
    createList,
    updateList,
    deleteList,
    manageListContacts,
    getStats,
    getTemplates,
    getTemplate,
    createTemplate,
    updateTemplate,
    manageTemplateVersion,
    deleteTemplate,
    getSuppressions,
    addSuppression,
    removeSuppression,
    getSuppressionGroups,
    validateEmail,
    getAuthenticatedDomains,
    authenticateDomain,
    validateDomain,
    manageEventWebhooks,
    manageScheduledSends
  ],
  triggerGroups: [emailEvents],
  triggers: [emailDelivered, emailDeliveryFailed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.sendgrid.com/v3/user/profile',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.sendgrid.com/api/v2/status.json'
      }
    })
  }
});
