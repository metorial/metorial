import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createComment,
  createCustomField,
  createDependency,
  createFolder,
  createTask,
  createTimelog,
  deleteComment,
  deleteDependency,
  deleteFolder,
  deleteTask,
  deleteTimelog,
  getCurrentUser,
  listAttachments,
  listComments,
  listContacts,
  listCustomFields,
  listDependencies,
  listFolders,
  listSpaces,
  listTasks,
  listTimelogs,
  listWorkflows,
  updateComment,
  updateFolder,
  updateTask,
  updateTimelog
} from './tools';
import { taskCreated, taskEvents } from './triggers/task-events-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    listTasks,
    createTask,
    updateTask,
    deleteTask,
    listFolders,
    createFolder,
    updateFolder,
    deleteFolder,
    listComments,
    createComment,
    updateComment,
    deleteComment,
    listTimelogs,
    createTimelog,
    updateTimelog,
    deleteTimelog,
    listContacts,
    getCurrentUser,
    listSpaces,
    listWorkflows,
    listCustomFields,
    createCustomField,
    listDependencies,
    createDependency,
    deleteDependency,
    listAttachments
  ],
  triggerGroups: [taskEvents],
  triggers: [taskCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://www.wrike.com/api/v4/contacts',
          expectStatus: [401]
        }
      ]
    })
  }
});
