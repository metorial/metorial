import { Slate } from 'slates';
import { spec } from './spec';
import {
  createAgent,
  deleteAgent,
  getAccountInfo,
  getAgent,
  getBatch,
  getExecution,
  listAgents,
  listExecutions,
  listPhoneNumbers,
  listVoiceProviders,
  listVoices,
  makeCall,
  manageBatch,
  manageKnowledgeBase,
  setupInbound,
  stopCall,
  updateAgent
} from './tools';
import {
  executionCompleted,
  executionEvents,
  executionUnsuccessful
} from './triggers/executions';
import { workflowCompleted, workflowEvents, workflowInterrupted } from './triggers/workflows';

export let provider = Slate.create({
  spec,
  tools: [
    createAgent,
    getAgent,
    listAgents,
    updateAgent,
    deleteAgent,
    makeCall,
    stopCall,
    manageBatch,
    getBatch,
    getExecution,
    listExecutions,
    manageKnowledgeBase,
    listPhoneNumbers,
    setupInbound,
    listVoices,
    listVoiceProviders,
    getAccountInfo
  ],
  triggerGroups: [executionEvents, workflowEvents],
  triggers: [executionCompleted, executionUnsuccessful, workflowCompleted, workflowInterrupted]
});
