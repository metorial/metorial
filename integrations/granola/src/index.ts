import { Slate } from 'slates';
import { spec } from './spec';
import { tools } from './tools';
import {
  noteAccessGranted,
  noteEdited,
  noteEvents,
  noteGenerated
} from './triggers/note-events';

export let provider = Slate.create({
  spec,
  tools,
  triggerGroups: [noteEvents],
  triggers: [noteGenerated, noteEdited, noteAccessGranted]
});
