import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  assignRepositoryTeam,
  createAccessToken,
  createOrgAccessToken,
  createRepository,
  createTeam,
  createWebhook,
  deleteAccessToken,
  deleteOrgAccessToken,
  deleteRepository,
  deleteTag,
  deleteTeam,
  deleteWebhook,
  getAccessToken,
  getOrgAccessToken,
  getRepository,
  getTag,
  listAccessTokens,
  listAuditLogActions,
  listAuditLogs,
  listOrgAccessTokens,
  listOrgMembers,
  listRepositories,
  listTags,
  listTeams,
  listWebhooks,
  manageTeamMembers,
  removeOrgMember,
  searchRepositories,
  updateAccessToken,
  updateOrgAccessToken,
  updateOrgMemberRole,
  updateRepository,
  updateRepositoryImmutableTags,
  verifyRepositoryImmutableTags
} from './tools';
import { repositoryAudit, repositoryTagPushed } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listRepositories,
    getRepository,
    createRepository,
    updateRepository,
    deleteRepository,
    listTags,
    getTag,
    deleteTag,
    searchRepositories,
    listOrgMembers,
    updateOrgMemberRole,
    removeOrgMember,
    listTeams,
    createTeam,
    deleteTeam,
    manageTeamMembers,
    assignRepositoryTeam,
    listWebhooks,
    createWebhook,
    deleteWebhook,
    listAccessTokens,
    getAccessToken,
    createAccessToken,
    updateAccessToken,
    deleteAccessToken,
    listOrgAccessTokens,
    getOrgAccessToken,
    createOrgAccessToken,
    updateOrgAccessToken,
    deleteOrgAccessToken,
    updateRepositoryImmutableTags,
    verifyRepositoryImmutableTags,
    listAuditLogs,
    listAuditLogActions
  ],
  triggerGroups: [repositoryAudit],
  triggers: [repositoryTagPushed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://hub.docker.com/v2/repositories/library/alpine/',
          expectStatus: [200],
          bodyIncludes: '"alpine"'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://hub.docker.com/v2/user/',
          expectStatus: [401]
        }
      ]
    })
  }
});
