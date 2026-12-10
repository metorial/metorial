import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createCourse,
  createCoursework,
  deleteCourse,
  deleteCoursework,
  getCourse,
  getUserProfile,
  listCourses,
  listCoursework,
  listRoster,
  manageAnnouncements,
  manageCourseworkMaterials,
  manageGuardians,
  manageInvitations,
  manageRoster,
  manageRubrics,
  manageSubmissions,
  manageTopics,
  updateCourse,
  updateCoursework
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    listCourses,
    getCourse,
    createCourse,
    updateCourse,
    deleteCourse,
    listRoster,
    manageRoster,
    manageInvitations,
    listCoursework,
    createCoursework,
    updateCoursework,
    deleteCoursework,
    manageSubmissions,
    manageAnnouncements,
    manageTopics,
    manageCourseworkMaterials,
    manageGuardians,
    getUserProfile,
    manageRubrics
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://classroom.googleapis.com/v1/courses',
          expectStatus: [401]
        }
      ]
    })
  }
});
