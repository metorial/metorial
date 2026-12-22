import { Slate } from 'slates';
import { spec } from './spec';
import {
  createBot,
  createFaq,
  createStarterQuestion,
  deleteBot,
  deleteFaq,
  deleteStarterQuestion,
  deleteTrainingData,
  endChat,
  generateResponse,
  getBot,
  getConversation,
  listBots,
  listConversations,
  listFaqs,
  listStarterPresets,
  listStarterQuestions,
  listTrainingData,
  updateStarterQuestion,
  uploadTrainingData
} from './tools';
import {
  conversationCreated,
  conversations,
  conversationUpdated,
  formSubmitted,
  messageCreated
} from './triggers/conversations';

export let provider = Slate.create({
  spec,
  tools: [
    generateResponse,
    listBots,
    getBot,
    createBot,
    deleteBot,
    uploadTrainingData,
    listTrainingData,
    deleteTrainingData,
    createFaq,
    listFaqs,
    deleteFaq,
    createStarterQuestion,
    updateStarterQuestion,
    listStarterPresets,
    listStarterQuestions,
    deleteStarterQuestion,
    listConversations,
    getConversation,
    endChat
  ],
  triggerGroups: [conversations],
  triggers: [conversationCreated, conversationUpdated, messageCreated, formSubmitted]
});
