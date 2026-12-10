import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  analyzeTextTool,
  createKeyTool,
  createTemporaryTokenTool,
  deleteInvitationTool,
  deleteKeyTool,
  deleteProjectTool,
  getBalancesTool,
  getBalanceTool,
  getBillingBreakdownTool,
  getBillingFieldsTool,
  getKeyTool,
  getMemberScopesTool,
  getModelTool,
  getProjectModelTool,
  getProjectRequestTool,
  getProjectTool,
  getUsageBreakdownTool,
  getUsageFieldsTool,
  getUsageTool,
  listInvitationsTool,
  listKeysTool,
  listMembersTool,
  listModelsTool,
  listProjectModelsTool,
  listProjectRequestsTool,
  listProjectsTool,
  listPurchasesTool,
  removeMemberTool,
  sendInvitationTool,
  textToSpeechTool,
  transcribeAudioTool,
  updateMemberScopesTool,
  updateProjectTool
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    transcribeAudioTool,
    textToSpeechTool,
    analyzeTextTool,
    createTemporaryTokenTool,
    listProjectsTool,
    getProjectTool,
    updateProjectTool,
    deleteProjectTool,
    listMembersTool,
    getMemberScopesTool,
    removeMemberTool,
    updateMemberScopesTool,
    listInvitationsTool,
    sendInvitationTool,
    deleteInvitationTool,
    listKeysTool,
    getKeyTool,
    createKeyTool,
    deleteKeyTool,
    listModelsTool,
    getModelTool,
    listProjectModelsTool,
    getProjectModelTool,
    getUsageTool,
    getUsageFieldsTool,
    getUsageBreakdownTool,
    listProjectRequestsTool,
    getProjectRequestTool,
    getBalancesTool,
    getBalanceTool,
    getBillingBreakdownTool,
    getBillingFieldsTool,
    listPurchasesTool
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.deepgram.com/v1/projects',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.deepgram.com/api/v2/status.json'
      }
    })
  }
});
