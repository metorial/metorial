import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  checkApiHealth,
  createCustomProperty,
  createGoal,
  createSharedLink,
  createSite,
  deleteCustomProperty,
  deleteGoal,
  deleteSite,
  getRealtimeVisitors,
  getSite,
  getTrackerInstallation,
  inviteGuest,
  listCustomProperties,
  listGoals,
  listGuests,
  listSites,
  listTeams,
  queryAnalytics,
  removeGuest,
  sendEvent,
  updateSite
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    queryAnalytics,
    getRealtimeVisitors,
    sendEvent,
    createSite,
    updateSite,
    deleteSite,
    getSite,
    listSites,
    createGoal,
    listGoals,
    deleteGoal,
    listCustomProperties,
    createCustomProperty,
    deleteCustomProperty,
    createSharedLink,
    listGuests,
    inviteGuest,
    removeGuest,
    listTeams,
    checkApiHealth,
    getTrackerInstallation
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://plausible.io/api/v1/stats/realtime/visitors?site_id=x',
          expectStatus: [401]
        }
      ]
    })
  }
});
