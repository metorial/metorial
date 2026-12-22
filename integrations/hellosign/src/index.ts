import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  bulkSendTemplateRequest,
  createReport,
  downloadFiles,
  getAccount,
  getEmbeddedUrls,
  getSignatureRequest,
  getTemplate,
  listSignatureRequests,
  listTemplates,
  manageBulkSendJobs,
  manageSignatureRequest,
  manageTeam,
  manageTemplate,
  sendSignatureRequest,
  sendTemplateRequest
} from './tools';
import { signatureRequestCreated, signatureRequests } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    sendSignatureRequest,
    sendTemplateRequest,
    bulkSendTemplateRequest,
    getSignatureRequest,
    listSignatureRequests,
    manageSignatureRequest,
    downloadFiles,
    manageBulkSendJobs,
    listTemplates,
    getTemplate,
    manageTemplate,
    getAccount,
    getEmbeddedUrls,
    manageTeam,
    createReport
  ],
  triggerGroups: [signatureRequests],
  triggers: [signatureRequestCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.hellosign.com/v3/account',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.hellosign.com/api/v2/status.json'
      }
    })
  }
});
