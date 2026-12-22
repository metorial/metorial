import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createGroup,
  deleteCollection,
  deleteGroup,
  getCollection,
  getGroup,
  getMember,
  getPolicy,
  importOrganization,
  inviteMember,
  listCollections,
  listGroups,
  listMembers,
  listPolicies,
  queryEvents,
  reinviteMember,
  removeMember,
  revokeRestoreMember,
  updateCollection,
  updateGroup,
  updateMember,
  updatePolicy
} from './tools';
import { loginActivity, memberActivity, organizationEvents } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    listMembers,
    getMember,
    inviteMember,
    updateMember,
    removeMember,
    reinviteMember,
    revokeRestoreMember,
    listGroups,
    getGroup,
    createGroup,
    updateGroup,
    deleteGroup,
    listCollections,
    getCollection,
    updateCollection,
    deleteCollection,
    listPolicies,
    getPolicy,
    updatePolicy,
    queryEvents,
    importOrganization
  ],
  triggerGroups: [organizationEvents],
  triggers: [memberActivity, loginActivity],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://identity.bitwarden.com/.well-known/openid-configuration',
          expectStatus: [200],
          bodyIncludes: 'issuer'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.bitwarden.com/public/members',
          expectStatus: [401]
        }
      ]
    })
  }
});
