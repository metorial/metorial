import { Slate } from 'slates';
import { spec } from './spec';
import {
  createAlias,
  deleteAlias,
  getAlias,
  getClicks,
  listAliases,
  listClicks,
  updateAlias
} from './tools';

import { clickEvents, linkClicked } from './triggers/clicks';

export let provider = Slate.create({
  spec,
  tools: [createAlias, getAlias, updateAlias, deleteAlias, listAliases, getClicks, listClicks],
  triggerGroups: [clickEvents],
  triggers: [linkClicked]
});
