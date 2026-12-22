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
import { courseWorkChanged, courseWorkEvents } from './triggers';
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
  triggerGroups: [courseWorkEvents],
  triggers: [courseWorkChanged],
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
