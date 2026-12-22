import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createCollector,
  createContact,
  createContactList,
  createContactsBulk,
  createSurvey,
  deleteCollector,
  deleteContactList,
  deleteSurvey,
  exportResponses,
  getFileUrl,
  getResource,
  getResponse,
  getResponses,
  getSurvey,
  getUser,
  listCollectors,
  listContactLists,
  listContacts,
  listReferenceData,
  listSurveys,
  manageContact,
  sendInvitation,
  updateCollector,
  updateSurvey
} from './tools';
import { responseCreated, surveyResponses } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listSurveys,
    getSurvey,
    createSurvey,
    updateSurvey,
    deleteSurvey,
    createCollector,
    updateCollector,
    listCollectors,
    deleteCollector,
    getResponses,
    getResponse,
    listContactLists,
    createContactList,
    listContacts,
    createContact,
    createContactsBulk,
    deleteContactList,
    sendInvitation,
    getUser,
    getResource,
    manageContact,
    listReferenceData,
    exportResponses,
    getFileUrl
  ],
  triggerGroups: [surveyResponses],
  triggers: [responseCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.surveymonkey.com/v3/users/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.surveymonkey.com/api/v2/status.json'
      }
    })
  }
});
