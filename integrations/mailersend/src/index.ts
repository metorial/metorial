import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addToSuppressions,
  createDomain,
  createIdentity,
  createVerificationList,
  deleteDomain,
  deleteIdentity,
  deleteRecipient,
  deleteTemplate,
  getActivity,
  getDomain,
  getRecipient,
  getSuppressions,
  getTemplate,
  getVerificationList,
  getVerificationListResults,
  listDomains,
  listIdentities,
  listRecipients,
  listTemplates,
  listVerificationLists,
  removeFromSuppressions,
  sendEmail,
  sendSms,
  startVerificationList,
  updateIdentity,
  verifyDomain,
  verifySingleEmail
} from './tools';
import { emailActivity, emailActivityTriggers } from './triggers/activity';

export let provider = Slate.create({
  spec,
  tools: [
    sendEmail,
    sendSms,
    listTemplates,
    getTemplate,
    deleteTemplate,
    listDomains,
    getDomain,
    createDomain,
    deleteDomain,
    verifyDomain,
    listIdentities,
    createIdentity,
    updateIdentity,
    deleteIdentity,
    verifySingleEmail,
    createVerificationList,
    getVerificationList,
    listVerificationLists,
    startVerificationList,
    getVerificationListResults,
    getActivity,
    getSuppressions,
    addToSuppressions,
    removeFromSuppressions,
    listRecipients,
    getRecipient,
    deleteRecipient
  ],
  triggerGroups: [emailActivity],
  triggers: emailActivityTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.mailersend.com/v1/domains',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.mailersend.com/api/v2/status.json'
      }
    })
  }
});
