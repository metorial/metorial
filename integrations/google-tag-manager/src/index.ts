import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  listAccounts,
  manageContainer,
  manageEnvironment,
  manageFolder,
  manageTag,
  manageTrigger,
  manageUserPermission,
  manageVariable,
  manageVersion,
  manageWorkspace,
  updateAccount
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    listAccounts,
    updateAccount,
    manageContainer,
    manageWorkspace,
    manageTag,
    manageTrigger,
    manageVariable,
    manageVersion,
    manageEnvironment,
    manageFolder,
    manageUserPermission
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://tagmanager.googleapis.com/tagmanager/v2/accounts',
          expectStatus: [401]
        }
      ]
    })
  }
});
