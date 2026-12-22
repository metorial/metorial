import { Slate } from 'slates';
import { spec } from './spec';
import {
  createAnnotationJobTool,
  createProjectTool,
  createVersionTool,
  deleteImagesTool,
  deleteProjectTool,
  exportDatasetTool,
  getImageTool,
  getProjectTool,
  getVersionTool,
  listAnnotationJobsTool,
  listBatchesTool,
  listModelsTool,
  listProjectsTool,
  manageImageTagsTool,
  runInferenceTool,
  searchImagesTool,
  stopTrainingTool,
  trainModelTool,
  uploadAnnotationTool,
  uploadImageTool,
  whoAmITool
} from './tools';
import {
  annotationJobCompleted,
  annotationJobInReview,
  annotationJobs,
  datasetVersionReady,
  datasetVersions,
  trainingCancelled,
  trainingFailed,
  trainingFinished,
  trainingStopped,
  trainings
} from './triggers';

export let provider = Slate.create({
  spec,
  triggerGroups: [datasetVersions, trainings, annotationJobs],
  triggers: [
    datasetVersionReady,
    trainingFinished,
    trainingFailed,
    trainingCancelled,
    trainingStopped,
    annotationJobInReview,
    annotationJobCompleted
  ],
  tools: [
    listProjectsTool,
    whoAmITool,
    listBatchesTool,
    deleteProjectTool,
    getProjectTool,
    createProjectTool,
    uploadImageTool,
    getImageTool,
    searchImagesTool,
    manageImageTagsTool,
    deleteImagesTool,
    getVersionTool,
    createVersionTool,
    trainModelTool,
    stopTrainingTool,
    listModelsTool,
    runInferenceTool,
    listAnnotationJobsTool,
    createAnnotationJobTool,
    exportDatasetTool,
    uploadAnnotationTool
  ]
});
