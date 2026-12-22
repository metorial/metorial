import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createGroup,
  deleteGroup,
  getCompany,
  getCurrentUser,
  getEmployee,
  getGroup,
  getLeaveBalances,
  getSamlMetadata,
  listCustomFields,
  listDepartments,
  listEmployees,
  listLeaveRequests,
  listLeaveTypes,
  listLevels,
  listTeams,
  listWorkLocations,
  processLeaveRequest,
  pushCandidate,
  updateGroup
} from './tools';
import {
  appEmployeeUpdated,
  employeeAppAccessGranted,
  employeeAppAccessRemoved,
  employeeHired,
  employeeTerminated,
  workforce
} from './triggers/workforce';

export let provider = Slate.create({
  spec,
  tools: [
    listEmployees,
    getEmployee,
    getCompany,
    createGroup,
    getGroup,
    updateGroup,
    deleteGroup,
    listLeaveRequests,
    processLeaveRequest,
    pushCandidate,
    listDepartments,
    listTeams,
    listWorkLocations,
    listLevels,
    getSamlMetadata,
    listLeaveTypes,
    getLeaveBalances,
    getCurrentUser,
    listCustomFields
  ],
  triggerGroups: [workforce],
  triggers: [
    employeeHired,
    employeeTerminated,
    employeeAppAccessGranted,
    employeeAppAccessRemoved,
    appEmployeeUpdated
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.rippling.com/platform/api/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
