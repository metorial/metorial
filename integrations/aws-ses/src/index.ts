import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getAccount,
  getEmailAddressInsights,
  getMessageInsights,
  manageConfigurationSet,
  manageContact,
  manageContactList,
  manageDedicatedIpPool,
  manageEmailIdentity,
  manageEmailTemplate,
  manageEventDestination,
  manageSuppression,
  sendBulkEmail,
  sendEmail
} from './tools';
import { suppressedAddressObserved, suppressionEvents } from './triggers/suppression-events';

export let provider = Slate.create({
  spec,
  tools: [
    sendEmail,
    sendBulkEmail,
    manageEmailTemplate,
    manageContactList,
    manageContact,
    manageEmailIdentity,
    manageSuppression,
    getAccount,
    manageConfigurationSet,
    manageDedicatedIpPool,
    manageEventDestination,
    getEmailAddressInsights,
    getMessageInsights
  ],
  triggerGroups: [suppressionEvents],
  triggers: [suppressedAddressObserved],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://email.us-east-1.amazonaws.com/',
          expectStatus: [404],
          bodyIncludes: 'UnknownOperationException'
        }
      ]
    })
  }
});
