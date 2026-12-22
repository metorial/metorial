import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createFunction,
  deleteFunction,
  generateDownloadUrl,
  generateUploadUrl,
  getFunction,
  getOperation,
  listFunctions,
  listRuntimes,
  manageIamPolicy,
  updateFunction
} from './tools';
import { functionOperationCompleted, functionOperationEvents } from './triggers/operations';
export let provider = Slate.create({
  spec,
  tools: [
    listFunctions,
    getFunction,
    createFunction,
    updateFunction,
    deleteFunction,
    listRuntimes,
    generateUploadUrl,
    generateDownloadUrl,
    manageIamPolicy,
    getOperation
  ],
  triggerGroups: [functionOperationEvents],
  triggers: [functionOperationCompleted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://cloudfunctions.googleapis.com/v2/projects/x/locations/-/functions',
          expectStatus: [401]
        }
      ]
    })
  }
});
