import { Slate } from 'slates';
import { spec } from './spec';
import {
  introspectSchema,
  listContentTypes,
  listSpaces,
  previewContent,
  queryContent
} from './tools';
import { assetEvents, assetPublished } from './triggers/assets-trigger-group';

export let provider = Slate.create({
  spec,
  tools: [queryContent, previewContent, introspectSchema, listContentTypes, listSpaces],
  triggerGroups: [assetEvents],
  triggers: [assetPublished]
});
