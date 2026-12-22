import { Slate } from 'slates';
import { spec } from './spec';
import {
  createTag,
  deleteTag,
  getAssets,
  getDimensions,
  getFileUrl,
  getModel,
  getNoteComments,
  getNotes,
  getSweeps,
  listFloors,
  listTags,
  purchaseAssetBundle,
  searchModels,
  updateModel,
  updateTag
} from './tools';
import { modelActivity, modelActivityTriggers } from './triggers/model-activity';
import { modelWebhooks, modelWebhookTriggers } from './triggers/model-webhooks';

export let provider = Slate.create({
  spec,
  tools: [
    searchModels,
    getModel,
    updateModel,
    listTags,
    createTag,
    updateTag,
    deleteTag,
    getAssets,
    purchaseAssetBundle,
    getSweeps,
    getDimensions,
    getNotes,
    getFileUrl,
    getNoteComments,
    listFloors
  ],
  triggerGroups: [modelActivity, modelWebhooks],
  triggers: [...modelActivityTriggers, ...modelWebhookTriggers]
});
