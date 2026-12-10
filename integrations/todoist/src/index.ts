import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  completeTask,
  createComment,
  createFilter,
  createLabel,
  createProject,
  createSection,
  createTask,
  deleteComment,
  deleteFilter,
  deleteLabel,
  deleteProject,
  deleteSection,
  deleteTask,
  getCollaborators,
  getComments,
  getCompletedTasks,
  getCurrentUser,
  getFilters,
  getLabels,
  getProductivityStats,
  getProjects,
  getSections,
  getTasks,
  moveTask,
  quickAddTask,
  updateComment,
  updateFilter,
  updateLabel,
  updateProject,
  updateSection,
  updateTask
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    createTask,
    getTasks,
    updateTask,
    completeTask,
    deleteTask,
    moveTask,
    quickAddTask,
    createProject,
    updateProject,
    deleteProject,
    getProjects,
    getSections,
    createSection,
    updateSection,
    deleteSection,
    getLabels,
    createLabel,
    updateLabel,
    deleteLabel,
    getComments,
    createComment,
    updateComment,
    deleteComment,
    getFilters,
    createFilter,
    updateFilter,
    deleteFilter,
    getCollaborators,
    getCompletedTasks,
    getCurrentUser,
    getProductivityStats
  ].map((tool: any) => tool.build()),
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.todoist.com/api/v1/projects',
          expectStatus: [401]
        }
      ]
    })
  }
});
