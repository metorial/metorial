import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addRepository,
  configureAnalysisTool,
  getCommitAnalysis,
  getCurrentUser,
  getPullRequestAnalysis,
  getQualitySettings,
  getRepositoryAnalysis,
  getSecurityItem,
  listBranches,
  listCodingStandards,
  listFiles,
  listOrganizations,
  listPeople,
  listPullRequests,
  listRepositories,
  listRepositoryTools,
  listToolPatterns,
  manageDastTarget,
  manageRepositoryToken,
  searchIssues,
  searchSbomDependencies,
  searchSecurityItems,
  setSecurityItemIgnored
} from './tools';
import { securityEvents, securityFindingDetected } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    listOrganizations,
    listRepositories,
    getRepositoryAnalysis,
    searchIssues,
    listPullRequests,
    getPullRequestAnalysis,
    addRepository,
    listFiles,
    searchSecurityItems,
    searchSbomDependencies,
    listRepositoryTools,
    configureAnalysisTool,
    manageDastTarget,
    listCodingStandards,
    listPeople,
    getCommitAnalysis,
    manageRepositoryToken,
    getCurrentUser,
    listBranches,
    getSecurityItem,
    setSecurityItemIgnored,
    listToolPatterns,
    getQualitySettings
  ],
  triggerGroups: [securityEvents],
  triggers: [securityFindingDetected],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://app.codacy.com/api/v3/user',
          expectStatus: [401]
        }
      ]
    })
  }
});
