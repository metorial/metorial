import { Slate } from 'slates';
import { spec } from './spec';
import {
  buildTranslationsTool,
  downloadFileTool,
  getCurrentUserTool,
  getFileUrl,
  getProjectTool,
  listFilesTool,
  listLanguagesTool,
  listMembersTool,
  listProjectsTool,
  manageGlossaryTool,
  manageProjectTool,
  manageSourceFileTool,
  manageStringsTool,
  manageTasksTool,
  manageTMTool,
  manageTranslationsTool,
  translationStatusTool
} from './tools';
import { accountEvents, crowdinTriggers, projectEvents } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    getCurrentUserTool,
    listLanguagesTool,
    getFileUrl,
    listProjectsTool,
    getProjectTool,
    manageProjectTool,
    listFilesTool,
    manageSourceFileTool,
    downloadFileTool,
    manageStringsTool,
    translationStatusTool,
    buildTranslationsTool,
    manageTranslationsTool,
    manageTMTool,
    manageGlossaryTool,
    manageTasksTool,
    listMembersTool
  ],
  triggerGroups: [projectEvents, accountEvents],
  triggers: crowdinTriggers
});
