import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createEmbeddedSigningUrl,
  createSenderView,
  deleteEnvelope,
  downloadDocument,
  getEnvelope,
  getEnvelopeAuditEvents,
  getEnvelopeRecipients,
  getTemplate,
  listEnvelopes,
  listTemplates,
  sendEnvelope,
  sendEnvelopeFromTemplate,
  voidEnvelope
} from './tools';
import { envelopeCompleted, envelopeEvents } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    sendEnvelope,
    getEnvelope,
    listEnvelopes,
    downloadDocument,
    getEnvelopeAuditEvents,
    listTemplates,
    getTemplate,
    sendEnvelopeFromTemplate,
    voidEnvelope,
    deleteEnvelope,
    createEmbeddedSigningUrl,
    createSenderView,
    getEnvelopeRecipients
  ],
  triggerGroups: [envelopeEvents],
  triggers: [envelopeCompleted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://account.docusign.com/.well-known/openid-configuration',
          expectStatus: [200],
          bodyIncludes: 'issuer'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://www.docusign.net/restapi/v2.1/accounts/x',
          expectStatus: [401],
          bodyIncludes: 'PARTNER_AUTHENTICATION_FAILED'
        }
      ]
    })
  }
});
