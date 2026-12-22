import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelTask,
  createBatch,
  createEvaluationTask,
  createProject,
  createTask,
  finalizeBatch,
  getBatch,
  getProject,
  getTask,
  importFile,
  listBatches,
  listProjects,
  listTasks,
  manageTeam,
  resendCallback,
  updateProject,
  updateTask
} from './tools';
import { taskCompleted, taskOutcomes } from './triggers';

export let provider = Slate.create({
  spec,
  triggerGroups: [taskOutcomes],
  triggers: [taskCompleted],
  tools: [
    createProject,
    getProject,
    listProjects,
    updateProject,
    createTask,
    getTask,
    listTasks,
    cancelTask,
    updateTask,
    createBatch,
    getBatch,
    listBatches,
    finalizeBatch,
    manageTeam,
    importFile,
    createEvaluationTask,
    resendCallback
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.scale.com/v1/projects',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.scale.com/api/v2/status.json'
      }
    })
  }
});
