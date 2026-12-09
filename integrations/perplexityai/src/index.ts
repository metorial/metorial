import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  agentCompletion,
  chatCompletion,
  createAsyncChatCompletion,
  generateContextualizedEmbeddings,
  generateEmbeddings,
  getAsyncChatCompletion,
  listAgentModels,
  listAsyncChatCompletions,
  webSearch
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    chatCompletion,
    createAsyncChatCompletion,
    getAsyncChatCompletion,
    listAsyncChatCompletions,
    webSearch,
    agentCompletion,
    listAgentModels,
    generateEmbeddings,
    generateContextualizedEmbeddings
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.perplexity.ai/chat/completions',
          expectStatus: [401],
          method: 'POST',
          body: '{}'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.perplexity.com/api/v2/status.json'
      }
    })
  }
});
