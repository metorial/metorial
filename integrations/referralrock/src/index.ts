import { Slate } from 'slates';
import { spec } from './spec';
import {
  createMember,
  createReferral,
  createReferralAction,
  createReward,
  getMemberAccessUrls,
  getMemberStats,
  getPayouts,
  getRewardRules,
  issueReward,
  listMembers,
  listPrograms,
  listReferrals,
  listRewards,
  manageEmailSubscriptions,
  processPayout,
  removeMember,
  removeReferral,
  removeReward,
  sendInviteFeed,
  submitCustomerFeed,
  updateMember,
  updateReferral,
  updateReward
} from './tools';
import { referralEvents, referralTriggers } from './triggers/referral-events';
export let provider = Slate.create({
  spec,
  tools: [
    listPrograms,
    listMembers,
    createMember,
    updateMember,
    removeMember,
    listReferrals,
    createReferral,
    updateReferral,
    updateReward,
    removeReferral,
    createReferralAction,
    listRewards,
    createReward,
    issueReward,
    removeReward,
    getRewardRules,
    getPayouts,
    processPayout,
    manageEmailSubscriptions,
    sendInviteFeed,
    submitCustomerFeed,
    getMemberAccessUrls,
    getMemberStats
  ],
  triggerGroups: [referralEvents],
  triggers: [...referralTriggers]
});
