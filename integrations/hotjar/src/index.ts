import { Slate } from 'slates';
import { spec } from './spec';
import { getSurvey, getSurveyResponses, listSurveys, userLookup } from './tools';
import { surveyResponseCreated, surveyResponseEvents } from './triggers/survey-responses';
export let provider = Slate.create({
  spec,
  tools: [listSurveys, getSurvey, getSurveyResponses, userLookup],
  triggerGroups: [surveyResponseEvents],
  triggers: [surveyResponseCreated]
});
