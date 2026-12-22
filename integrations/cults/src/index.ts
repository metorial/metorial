import { Slate } from 'slates';
import { spec } from './spec';
import {
  addCreationToPrintlist,
  browseCreations,
  createCreation,
  createDiscount,
  createPrintlist,
  deletePrintlist,
  getCategories,
  getCreation,
  getLicenses,
  getMyCreations,
  getMyLikedCreations,
  getMyOrders,
  getMyPrintlists,
  getMyProfile,
  getMySales,
  getUser,
  notifyDownloaders,
  removeCreationFromPrintlist,
  searchCreations,
  updateCreation,
  updatePrintlist
} from './tools';
import { activityTriggers, designs, sales } from './triggers/activity';

export let provider = Slate.create({
  spec,
  tools: [
    searchCreations,
    browseCreations,
    getCreation,
    getMyProfile,
    getUser,
    getMySales,
    getMyOrders,
    getMyCreations,
    createCreation,
    updateCreation,
    getCategories,
    getLicenses,
    getMyLikedCreations,
    getMyPrintlists,
    createPrintlist,
    updatePrintlist,
    deletePrintlist,
    addCreationToPrintlist,
    removeCreationFromPrintlist,
    createDiscount,
    notifyDownloaders
  ],
  triggerGroups: [sales, designs],
  triggers: activityTriggers
});
