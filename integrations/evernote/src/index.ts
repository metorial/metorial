import { Slate } from 'slates';
import { spec } from './spec';
import {
  copyNoteTool,
  createNotebookTool,
  createNoteTool,
  deleteNoteTool,
  downloadResourceTool,
  getNoteContentTool,
  getNoteTool,
  listNotebooksTool,
  listSavedSearchesTool,
  listTagsTool,
  manageTagTool,
  searchNotesTool,
  updateNotebookTool,
  updateNoteTool
} from './tools';
import { noteChanged, noteChanges } from './triggers/note-changes';
export let provider = Slate.create({
  spec,
  triggerGroups: [noteChanges],
  triggers: [noteChanged],
  tools: [
    listNotebooksTool,
    createNotebookTool,
    updateNotebookTool,
    createNoteTool,
    getNoteTool,
    getNoteContentTool,
    downloadResourceTool,
    updateNoteTool,
    deleteNoteTool,
    searchNotesTool,
    listTagsTool,
    listSavedSearchesTool,
    manageTagTool,
    copyNoteTool
  ]
});
