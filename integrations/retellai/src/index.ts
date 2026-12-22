import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createAgent,
  createBatchCall,
  createKnowledgeBase,
  createRetellLlm,
  createWebCall,
  deleteAgent,
  deleteCall,
  deleteKnowledgeBase,
  deletePhoneNumber,
  deleteRetellLlm,
  downloadCallRecording,
  getAgent,
  getCall,
  getConcurrency,
  getFileUrl,
  getKnowledgeBase,
  getPhoneNumber,
  getRetellLlm,
  listAgents,
  listCalls,
  listKnowledgeBases,
  listPhoneNumbers,
  listRetellLlms,
  listVoices,
  makePhoneCall,
  publishAgent,
  purchasePhoneNumber,
  updateAgent,
  updatePhoneNumber,
  updateRetellLlm
} from './tools';
import {
  callAnalyzed,
  callEnded,
  callEvents,
  callStarted,
  chatAnalyzed,
  chatEnded,
  chatEvents,
  chatStarted
} from './triggers/history';

export let provider = Slate.create({
  spec,
  tools: [
    createKnowledgeBase,
    createRetellLlm,
    getRetellLlm,
    listRetellLlms,
    updateRetellLlm,
    deleteRetellLlm,
    publishAgent,
    downloadCallRecording,
    getFileUrl,
    listAgents,
    getAgent,
    createAgent,
    updateAgent,
    deleteAgent,
    makePhoneCall,
    createWebCall,
    getCall,
    listCalls,
    deleteCall,
    createBatchCall,
    listPhoneNumbers,
    getPhoneNumber,
    purchasePhoneNumber,
    updatePhoneNumber,
    deletePhoneNumber,
    listKnowledgeBases,
    getKnowledgeBase,
    deleteKnowledgeBase,
    listVoices,
    getConcurrency
  ],
  triggerGroups: [callEvents, chatEvents],
  triggers: [callStarted, callEnded, callAnalyzed, chatStarted, chatEnded, chatAnalyzed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.retellai.com/list-agents',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.retellai.com/api/v2/status.json'
      }
    })
  }
});
