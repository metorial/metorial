import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getFunction,
  getFunctionApp,
  invokeFunction,
  listDeployments,
  listFunctionApps,
  listFunctions,
  manageAppSettings,
  manageFunctionApp,
  manageKeys,
  manageSlots
} from './tools';
import { triggerGroups, triggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listFunctionApps,
    getFunctionApp,
    manageFunctionApp,
    listFunctions,
    getFunction,
    invokeFunction,
    manageKeys,
    manageAppSettings,
    manageSlots,
    listDeployments
  ],
  triggerGroups,
  triggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration',
          expectStatus: [200],
          bodyIncludes: 'token_endpoint'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://management.azure.com/subscriptions?api-version=2020-01-01',
          expectStatus: [401],
          bodyIncludes: 'AuthenticationFailed'
        }
      ]
    })
  }
});
