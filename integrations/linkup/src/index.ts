import { Slate } from 'slates';
import { spec } from './spec';
import {
  checkCreditBalance,
  createResearch,
  fetchWebpage,
  getResearch,
  listResearch,
  webSearch
} from './tools';

import { researchEvents, researchFinished } from './triggers/research';

export let provider = Slate.create({
  spec,
  tools: [
    webSearch,
    fetchWebpage,
    checkCreditBalance,
    createResearch,
    getResearch,
    listResearch
  ],
  triggerGroups: [researchEvents],
  triggers: [researchFinished]
});
