import { Slate } from 'slates';
import { spec } from './spec';
import {
  addMemory,
  deleteEntity,
  deleteMemory,
  getCurrentUser,
  getEvent,
  getMemory,
  listEntities,
  listMemories,
  searchMemories,
  updateMemory
} from './tools';
import { memoryOperations, operationFailed } from './triggers';

export let provider = Slate.create({
  spec,
  triggerGroups: [memoryOperations],
  triggers: [operationFailed],
  tools: [
    addMemory,
    searchMemories,
    getMemory,
    listMemories,
    updateMemory,
    deleteMemory,
    listEntities,
    deleteEntity,
    getCurrentUser,
    getEvent
  ]
});
