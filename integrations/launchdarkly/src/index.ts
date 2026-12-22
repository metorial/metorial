import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createFeatureFlag,
  deleteFeatureFlag,
  getCurrentIdentity,
  getExperiment,
  getFeatureFlag,
  getMetric,
  getSegment,
  inviteMembers,
  listEnvironments,
  listExperiments,
  listFeatureFlags,
  listMembers,
  listMetrics,
  listProjects,
  listSegments,
  manageEnvironment,
  manageProject,
  manageSegment,
  queryAuditLog,
  searchContexts,
  toggleFeatureFlag,
  updateFeatureFlag
} from './tools';
import { featureFlagChanged, flagEvents } from './triggers/flag-events';
export let provider = Slate.create({
  spec,
  tools: [
    getCurrentIdentity,
    listFeatureFlags,
    getFeatureFlag,
    createFeatureFlag,
    updateFeatureFlag,
    toggleFeatureFlag,
    deleteFeatureFlag,
    listProjects,
    manageProject,
    listEnvironments,
    manageEnvironment,
    listSegments,
    getSegment,
    manageSegment,
    queryAuditLog,
    listMembers,
    inviteMembers,
    searchContexts,
    listMetrics,
    getMetric,
    listExperiments,
    getExperiment
  ],
  triggerGroups: [flagEvents],
  triggers: [featureFlagChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://app.launchdarkly.com/api/v2/projects',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.launchdarkly.com/api/v2/status.json'
      }
    })
  }
});
