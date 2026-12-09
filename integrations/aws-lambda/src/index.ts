import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  configureAsyncInvocation,
  createFunction,
  deleteFunction,
  getAccountSettings,
  getFunction,
  invokeFunction,
  listFunctions,
  manageAlias,
  manageConcurrency,
  manageDurableExecution,
  manageEventSourceMapping,
  manageFunctionUrl,
  manageLayer,
  managePermission,
  manageRecursionConfig,
  manageRuntimeManagement,
  manageTags,
  publishVersion,
  updateFunction
} from './tools/index';
export let provider = Slate.create({
  spec,
  tools: [
    listFunctions,
    getFunction,
    createFunction,
    updateFunction,
    deleteFunction,
    invokeFunction,
    publishVersion,
    manageAlias,
    manageLayer,
    manageEventSourceMapping,
    manageFunctionUrl,
    manageConcurrency,
    managePermission,
    manageTags,
    configureAsyncInvocation,
    manageDurableExecution,
    getAccountSettings,
    manageRuntimeManagement,
    manageRecursionConfig
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://lambda.us-east-1.amazonaws.com/2015-03-31/functions',
          expectStatus: [403],
          bodyIncludes: 'Missing Authentication Token'
        }
      ]
    })
  }
});
