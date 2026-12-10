import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createApiKey,
  createEmbedding,
  createGuardrail,
  createResponse,
  deleteApiKey,
  deleteGuardrail,
  getApiKey,
  getCredits,
  getGenerationStats,
  getGuardrail,
  getKeyInfo,
  getModel,
  listApiKeys,
  listEmbeddingModels,
  listGuardrails,
  listModelEndpoints,
  listModels,
  listProviders,
  sendChatCompletion,
  updateApiKey,
  updateGuardrail
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    sendChatCompletion,
    createResponse,
    createEmbedding,
    listEmbeddingModels,
    listModels,
    getModel,
    listModelEndpoints,
    listProviders,
    getGenerationStats,
    getCredits,
    getKeyInfo,
    listApiKeys,
    createApiKey,
    getApiKey,
    updateApiKey,
    deleteApiKey,
    listGuardrails,
    createGuardrail,
    getGuardrail,
    updateGuardrail,
    deleteGuardrail
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://openrouter.ai/api/v1/models',
          expectStatus: [200],
          bodyIncludes: '"data"'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://openrouter.ai/api/v1/key',
          expectStatus: [401]
        }
      ]
    })
  }
});
