import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createActivity,
  exploreSegments,
  getActivity,
  getActivityStreams,
  getAthleteProfile,
  getClub,
  getGear,
  getRoute,
  getRouteDetails,
  getSegment,
  getSegmentEffort,
  getSegmentEfforts,
  getSegmentStreams,
  listActivities,
  listActivityComments,
  listClubs,
  listRoutes,
  listStarredSegments,
  starSegment,
  updateActivity,
  updateAthlete
} from './tools';
import { activityCreated, athleteActivities } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    getRouteDetails,
    listActivityComments,
    listStarredSegments,
    getSegmentEffort,
    getSegmentStreams,
    getAthleteProfile,
    updateAthlete,
    listActivities,
    getActivity,
    createActivity,
    updateActivity,
    getActivityStreams,
    exploreSegments,
    getSegment,
    starSegment,
    getSegmentEfforts,
    getRoute,
    listRoutes,
    getClub,
    listClubs,
    getGear
  ],
  triggerGroups: [athleteActivities],
  triggers: [activityCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://www.strava.com/api/v3/athlete',
          expectStatus: [401]
        }
      ]
    })
  }
});
