import { Slate } from 'slates';
import { spec } from './spec';
import {
  bulkCases,
  bulkGetCases,
  createCase,
  getCase,
  getCurrentUser,
  getForm,
  listApplications,
  listCases,
  listForms,
  listGroups,
  listLookupTables,
  listMobileWorkers,
  listProjects,
  listWebUsers,
  manageGroup,
  manageMobileWorker,
  sendSms,
  updateCase
} from './tools';
import { caseChanged, dataEvents, formSubmitted } from './triggers/data';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    listProjects,
    bulkGetCases,
    listCases,
    getCase,
    createCase,
    updateCase,
    bulkCases,
    listForms,
    getForm,
    listMobileWorkers,
    manageMobileWorker,
    listWebUsers,
    listGroups,
    manageGroup,
    listApplications,
    listLookupTables,
    sendSms
  ],
  triggerGroups: [dataEvents],
  triggers: [formSubmitted, caseChanged]
});
