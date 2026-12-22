import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelAgentRun,
  createAgentRun,
  createCloudAgent,
  deleteAgent,
  deleteRepoBlocklist,
  downloadArtifact,
  downloadCloudArtifact,
  followUpAgent,
  getAgent,
  getAgentRun,
  getApiKeyInfo,
  getAuditLogs,
  getCloudAgent,
  getConversation,
  getDailyUsage,
  getFileUrl,
  getRepoBlocklists,
  getSpend,
  getTeamMembers,
  getTeamSpending,
  getUsageEvents,
  launchAgent,
  listAgentArtifacts,
  listAgentRuns,
  listAgents,
  listCloudAgentArtifacts,
  listCloudAgents,
  listModels,
  listRepositories,
  listTeamMembers,
  manageCloudAgent,
  removeTeamMember,
  setSpendLimit,
  stopAgent,
  upsertRepoBlocklists
} from './tools';
import {
  auditApiKey,
  auditAuthentication,
  auditEvents,
  auditMembership
} from './triggers/audit';

export let provider = Slate.create({
  spec,
  tools: [
    createCloudAgent,
    listCloudAgents,
    getCloudAgent,
    createAgentRun,
    listAgentRuns,
    getAgentRun,
    cancelAgentRun,
    manageCloudAgent,
    listCloudAgentArtifacts,
    downloadCloudArtifact,
    getFileUrl,
    listTeamMembers,
    getTeamSpending,
    launchAgent,
    getAgent,
    listAgents,
    followUpAgent,
    stopAgent,
    deleteAgent,
    getConversation,
    listAgentArtifacts,
    downloadArtifact,
    listRepositories,
    listModels,
    getApiKeyInfo,
    getTeamMembers,
    removeTeamMember,
    setSpendLimit,
    getDailyUsage,
    getSpend,
    getUsageEvents,
    getAuditLogs,
    getRepoBlocklists,
    upsertRepoBlocklists,
    deleteRepoBlocklist
  ],
  triggerGroups: [auditEvents],
  triggers: [auditAuthentication, auditMembership, auditApiKey],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.cursor.com/v0/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.cursor.com/api/v2/status.json'
      }
    })
  }
});
