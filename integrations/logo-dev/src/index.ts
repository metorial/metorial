import { Slate } from 'slates';
import { toolCategories } from './categories';
import { spec } from './spec';
import {
  describeBrand,
  downloadBrandImage,
  getFileUrl,
  getLogoUrl,
  lookupBrand,
  searchBrands
} from './tools';
import { brandEvents, brandIndexed, brandUpdated } from './triggers/brand-events';

export let provider = Slate.create({
  spec,
  tools: [
    getLogoUrl,
    searchBrands,
    describeBrand,
    lookupBrand,
    downloadBrandImage,
    getFileUrl
  ],
  toolCategories,
  triggerGroups: [brandEvents],
  triggers: [brandUpdated, brandIndexed]
});
