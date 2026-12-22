import { Slate } from 'slates';
import { spec } from './spec';
import {
  cancelFindall,
  chatCompletion,
  createMonitor,
  deepResearch,
  enrichFindall,
  extendFindall,
  extractContent,
  findEntities,
  getFindallResults,
  getFindallSchema,
  getTaskRun,
  ingestFindall,
  manageMonitor,
  webSearch
} from './tools';
import {
  monitorEventDetected,
  monitorEvents,
  monitorExecutionCompleted,
  monitorExecutionFailed
} from './triggers/monitor-events';
import { taskGroupEvents, taskGroupRunFinished } from './triggers/task-group-events';

export let provider = Slate.create({
  spec,
  tools: [
    webSearch,
    extractContent,
    deepResearch,
    getTaskRun,
    chatCompletion,
    findEntities,
    getFindallResults,
    ingestFindall,
    enrichFindall,
    createMonitor,
    manageMonitor,
    cancelFindall,
    extendFindall,
    getFindallSchema
  ],
  triggerGroups: [monitorEvents, taskGroupEvents],
  triggers: [
    monitorEventDetected,
    monitorExecutionCompleted,
    monitorExecutionFailed,
    taskGroupRunFinished
  ]
});
