import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createUser,
  deleteUser,
  enrollMfaFactor,
  getApp,
  getEventTypes,
  getGroup,
  getMfaFactors,
  getRole,
  getUser,
  listApps,
  listEvents,
  listGroups,
  listRoles,
  listUsers,
  manageApp,
  manageRole,
  manageUserRoles,
  updateUser,
  verifyMfaFactor
} from './tools';
import { userCreated, userDeleted, userLifecycleEvents } from './triggers/user-lifecycle';

export let provider = Slate.create({
  spec,
  tools: [
    listUsers.build(),
    getUser.build(),
    getRole.build(),
    getGroup.build(),
    createUser.build(),
    updateUser.build(),
    deleteUser.build(),
    listRoles.build(),
    manageRole.build(),
    listApps.build(),
    getApp.build(),
    manageApp.build(),
    listGroups.build(),
    listEvents.build(),
    getEventTypes.build(),
    manageUserRoles.build(),
    getMfaFactors.build(),
    enrollMfaFactor.build(),
    verifyMfaFactor.build()
  ],
  triggerGroups: [userLifecycleEvents],
  triggers: [userCreated, userDeleted],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.us.onelogin.com/auth/oauth2/v2/token',
          expectStatus: [400],
          method: 'POST',
          body: '{}'
        }
      ]
    })
  }
});
