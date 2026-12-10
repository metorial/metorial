import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addPersonToCadence,
  createAccount,
  createNote,
  createPerson,
  createTask,
  deleteAccount,
  deleteNote,
  deletePerson,
  deleteTask,
  getAccount,
  getCadence,
  getEmailTemplate,
  getMe,
  getNote,
  getPerson,
  getTask,
  listAccounts,
  listCadenceMemberships,
  listCadences,
  listCallActivities,
  listEmailActivities,
  listEmailTemplates,
  listNotes,
  listPeople,
  listTasks,
  listUsers,
  logCall,
  removePersonFromCadence,
  updateAccount,
  updateNote,
  updatePerson,
  updateTask
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    createPerson,
    updatePerson,
    getPerson,
    deletePerson,
    listPeople,
    createAccount,
    updateAccount,
    getAccount,
    deleteAccount,
    listAccounts,
    listCadences,
    getCadence,
    addPersonToCadence,
    removePersonFromCadence,
    listEmailActivities,
    listCallActivities,
    logCall,
    createNote,
    updateNote,
    listNotes,
    listEmailTemplates,
    getEmailTemplate,
    listTasks,
    getTask,
    createTask,
    updateTask,
    deleteTask,
    listUsers,
    getMe,
    getNote,
    deleteNote,
    listCadenceMemberships
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.salesloft.com/v2/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.salesloft.com/api/v2/status.json'
      }
    })
  }
});
