import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addComment,
  browseRepository,
  createRelease,
  deletePipeline,
  getPipeline,
  getPipelineJobs,
  getProject,
  getTestReport,
  lintCiConfig,
  listDeployments,
  listGroups,
  listIssues,
  listJobs,
  listMergeRequests,
  listPipelines,
  listProjects,
  manageBranch,
  manageEnvironments,
  manageFile,
  manageIssue,
  manageJob,
  manageMergeRequest,
  managePipeline,
  manageProject,
  manageRunners,
  manageSchedules,
  manageTriggers,
  manageVariables,
  runPipeline,
  search
} from './tools';
import { projectEvents, projectTriggers } from './triggers/project-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    listProjects,
    getProject,
    manageProject,
    listIssues,
    manageIssue,
    listMergeRequests,
    manageMergeRequest,
    listPipelines,
    getPipeline,
    runPipeline,
    deletePipeline,
    listJobs,
    manageJob,
    managePipeline,
    getPipelineJobs,
    manageVariables,
    manageEnvironments,
    manageRunners,
    manageSchedules,
    manageTriggers,
    lintCiConfig,
    listDeployments,
    getTestReport,
    browseRepository,
    manageBranch,
    manageFile,
    addComment,
    search,
    createRelease,
    listGroups
  ],
  triggerGroups: [projectEvents],
  triggers: projectTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://gitlab.com/api/v4/projects/278964',
          expectStatus: [200],
          bodyIncludes: '"id":278964'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://gitlab.com/api/v4/user',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statusio',
        url: 'https://status.gitlab.com/1.0/status/5b36dc6502d06804c08349f7'
      }
    })
  }
});
