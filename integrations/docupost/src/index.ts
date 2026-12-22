import { Slate } from 'slates';
import { spec } from './spec';
import { getBalance, sendLetter, sendPostcard } from './tools';
import { letterEvents, letterStatusChanged } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [sendLetter, sendPostcard, getBalance],
  triggerGroups: [letterEvents],
  triggers: [letterStatusChanged]
});
