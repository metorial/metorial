import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createInteractionTool,
  getFlexConfigurationTool,
  getInteractionTool,
  getWorkspaceStatisticsTool,
  listConversationMessagesTool,
  listWorkspacesTool,
  manageActivitiesTool,
  manageConversationParticipantsTool,
  manageConversationsTool,
  manageFlexFlowsTool,
  manageInteractionChannelTool,
  manageInteractionParticipantsTool,
  manageStudioFlowsTool,
  manageTaskQueuesTool,
  manageTasksTool,
  manageWorkersTool,
  manageWorkflowsTool,
  sendConversationMessageTool
} from './tools';
import { taskEvents, triggers } from './triggers';

export let provider = Slate.create({
  spec,
  triggerGroups: [taskEvents],
  triggers,
  tools: [
    createInteractionTool,
    getInteractionTool,
    listWorkspacesTool,
    manageInteractionChannelTool,
    manageInteractionParticipantsTool,
    manageWorkersTool,
    manageTaskQueuesTool,
    manageTasksTool,
    manageWorkflowsTool,
    manageActivitiesTool,
    getFlexConfigurationTool,
    manageFlexFlowsTool,
    manageConversationsTool,
    manageConversationParticipantsTool,
    sendConversationMessageTool,
    listConversationMessagesTool,
    manageStudioFlowsTool,
    getWorkspaceStatisticsTool
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.twilio.com/2010-04-01/Accounts.json',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.twilio.com/api/v2/status.json'
      }
    })
  }
});
