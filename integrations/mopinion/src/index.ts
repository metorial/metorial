import { Slate } from 'slates';
import { spec } from './spec';
import {
  getAccount,
  getDataset,
  getFeedback,
  getFields,
  listDeployments,
  listReports,
  manageDataset,
  manageDeployment,
  manageReport
} from './tools';
import { feedbackEvents, feedbackReceived } from './triggers/feedback';

export let provider = Slate.create({
  spec,
  tools: [
    getAccount,
    getDataset,
    getFeedback,
    getFields,
    listReports,
    listDeployments,
    manageReport,
    manageDataset,
    manageDeployment
  ],
  triggerGroups: [feedbackEvents],
  triggers: [feedbackReceived]
});
