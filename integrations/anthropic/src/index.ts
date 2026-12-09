import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  countTokens,
  getOrganization,
  getUsageReport,
  listModels,
  manageApiKeys,
  manageFiles,
  manageMessageBatch,
  manageOrganizationMembers,
  manageWorkspaces,
  sendMessage
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    sendMessage,
    countTokens,
    listModels,
    manageMessageBatch,
    manageOrganizationMembers,
    manageWorkspaces,
    manageApiKeys,
    getOrganization,
    manageFiles,
    getUsageReport
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.anthropic.com/v1/models',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.claude.com/api/v2/status.json'
      }
    })
  }
});
