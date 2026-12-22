import { Slate } from 'slates';
import { spec } from './spec';
import {
  getAnswers,
  getCustomer,
  getResponses,
  getTeamMember,
  listCustomers,
  listQuestions,
  listSurveys,
  listTeamMembers,
  sendSurveyEmail,
  upsertCustomer
} from './tools';
import { responseEvents, responseReceived, responseUpdated } from './triggers/responses';

export let provider = Slate.create({
  spec,
  tools: [
    listSurveys,
    listQuestions,
    getAnswers,
    getResponses,
    listCustomers,
    getCustomer,
    upsertCustomer,
    sendSurveyEmail,
    getTeamMember,
    listTeamMembers
  ],
  triggerGroups: [responseEvents],
  triggers: [responseReceived, responseUpdated]
});
