import { Slate } from 'slates';
import { spec } from './spec';
import {
  activateSubscriber,
  addUpdateSubscriber,
  deactivateSubscriber,
  deleteCampaign,
  deleteSubscriber,
  findSubscriber,
  getCampaignDeliveryStatus,
  listCampaigns,
  listCustomFields,
  listSubcategories,
  manageCampaign,
  sendCampaign,
  sendTransactionalEmail,
  tagSubscriber,
  untagSubscriber
} from './tools';
import { emailEvents, emailTriggers } from './triggers/email-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    addUpdateSubscriber,
    findSubscriber,
    getCampaignDeliveryStatus,
    deactivateSubscriber,
    activateSubscriber,
    deleteSubscriber,
    tagSubscriber,
    untagSubscriber,
    sendTransactionalEmail,
    manageCampaign,
    sendCampaign,
    deleteCampaign,
    listCampaigns,
    listSubcategories,
    listCustomFields
  ],
  triggerGroups: [emailEvents],
  triggers: emailTriggers
});
