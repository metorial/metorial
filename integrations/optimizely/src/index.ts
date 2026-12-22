import { Slate } from 'slates';
import { spec } from './spec';
import {
  getCurrentUser,
  listEnvironments,
  listEvents,
  manageAudience,
  manageCmpAsset,
  manageCmpCampaign,
  manageCmpTask,
  manageCmsContent,
  manageCustomer,
  manageExperiment,
  manageFeatureFlag,
  manageMailing,
  manageProject,
  manageRecipientList,
  sendOdpEvent
} from './tools';
import { datafileUpdated, featureProjectEvents } from './triggers/feature-webhooks';
import { projectAudit, projectAuditChangeRecorded } from './triggers/project-audit';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUser,
    listEnvironments,
    listEvents,
    manageProject,
    manageExperiment,
    manageAudience,
    manageFeatureFlag,
    manageCmpTask,
    manageCmpCampaign,
    manageCmpAsset,
    manageCmsContent,
    manageMailing,
    manageRecipientList,
    manageCustomer,
    sendOdpEvent
  ],
  triggerGroups: [featureProjectEvents, projectAudit],
  triggers: [datafileUpdated, projectAuditChangeRecorded]
});
