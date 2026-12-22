import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createAccount,
  createContact,
  createNote,
  createOpportunity,
  createTag,
  createTask,
  deleteAccount,
  deleteContact,
  deleteNote,
  deleteOpportunity,
  deleteTag,
  deleteTask,
  getAccount,
  getContact,
  getMe,
  getOpportunity,
  getWorkflow,
  listAccounts,
  listContacts,
  listCurrencies,
  listCustomFields,
  listNotes,
  listOpportunities,
  listPipelines,
  listTags,
  listTasks,
  listUsers,
  listWorkflows,
  logCall,
  logMeeting,
  updateAccount,
  updateContact,
  updateNote,
  updateOpportunity,
  updateTag,
  updateTask
} from './tools';
import { contactCreated, contactEvents, contactUpdated } from './triggers/contact-events';
export let provider = Slate.create({
  spec,
  tools: [
    listAccounts,
    getAccount,
    createAccount,
    updateAccount,
    deleteAccount,
    listContacts,
    getContact,
    createContact,
    updateContact,
    deleteContact,
    listOpportunities,
    getOpportunity,
    createOpportunity,
    updateOpportunity,
    deleteOpportunity,
    listTasks,
    createTask,
    updateTask,
    deleteTask,
    createNote,
    updateNote,
    deleteNote,
    logMeeting,
    logCall,
    listTags,
    createTag,
    updateTag,
    deleteTag,
    listPipelines,
    listUsers,
    getMe,
    listWorkflows,
    getWorkflow,
    listCurrencies,
    listNotes,
    listCustomFields
  ],
  triggerGroups: [contactEvents],
  triggers: [contactCreated, contactUpdated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.salesflare.com/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
