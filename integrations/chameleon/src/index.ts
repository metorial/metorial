import { Slate } from 'slates';
import { spec } from './spec';
import {
  deleteCompany,
  deleteProfile,
  getProfile,
  listCompanies,
  listExperiences,
  listMicrosurveys,
  listSegments,
  listSurveyResponses,
  listTags,
  listTourInteractions,
  listTours,
  manageDeliveries,
  manageDomains,
  manageEnvironments,
  manageWebhooks,
  searchProfiles,
  updateExperience,
  updateMicrosurvey,
  updateTour,
  upsertCompany,
  upsertProfile,
  whoAmI
} from './tools';
import { surveyEvents, surveySubmitted } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    whoAmI,
    upsertProfile,
    upsertCompany,
    searchProfiles,
    getProfile,
    deleteProfile,
    listCompanies,
    deleteCompany,
    listTours,
    updateTour,
    listMicrosurveys,
    updateMicrosurvey,
    listSurveyResponses,
    listSegments,
    listTourInteractions,
    manageDeliveries,
    listExperiences,
    updateExperience,
    manageDomains,
    manageEnvironments,
    manageWebhooks,
    listTags
  ],
  triggerGroups: [surveyEvents],
  triggers: [surveySubmitted]
});
