import { Slate } from 'slates';
import { spec } from './spec';
import { getPromotionLeadsTool, getUserTool, listPromotionsTool } from './tools';
import { leadCreated, promotionLeadEvents } from './triggers/promotion-leads';

export let provider = Slate.create({
  spec,
  tools: [getUserTool, listPromotionsTool, getPromotionLeadsTool],
  triggerGroups: [promotionLeadEvents],
  triggers: [leadCreated]
});
