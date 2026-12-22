import { Slate } from 'slates';
import { spec } from './spec';
import {
  createProject,
  getCompanyInfo,
  getCurrentUser,
  getEmployee,
  getEmployeeProjects,
  getEmployees,
  getProjects,
  startProjectTracking,
  stopProjectTracking
} from './tools';
import { projectCreated, projectEvents } from './triggers/projects';

export let provider = Slate.create({
  spec,
  tools: [
    getCompanyInfo,
    getCurrentUser,
    getEmployee,
    getEmployeeProjects,
    getEmployees,
    getProjects,
    createProject,
    startProjectTracking,
    stopProjectTracking
  ],
  triggerGroups: [projectEvents],
  triggers: [projectCreated]
});
