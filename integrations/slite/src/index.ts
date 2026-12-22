import { Slate } from 'slates';
import { spec } from './spec';
import {
  askQuestion,
  auditKnowledgeBase,
  createNote,
  deleteNote,
  downloadNote,
  findUserOrGroup,
  getAskThread,
  getCurrentUser,
  getNote,
  listNotes,
  manageCustomContent,
  manageNoteLifecycle,
  searchNotes,
  updateNote,
  updateTile
} from './tools';
import { noteEdited, noteEvents } from './triggers/notes';

export let provider = Slate.create({
  spec,
  tools: [
    createNote,
    getNote,
    updateNote,
    deleteNote,
    searchNotes,
    askQuestion,
    manageNoteLifecycle,
    updateTile,
    listNotes,
    findUserOrGroup,
    manageCustomContent,
    auditKnowledgeBase,
    getCurrentUser,
    downloadNote,
    getAskThread
  ],
  triggerGroups: [noteEvents],
  triggers: [noteEdited]
});
