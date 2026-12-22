import { Slate } from 'slates';
import { spec } from './spec';
import {
  countRadiusSearch,
  estimateMailer,
  getCreative,
  listCreatives,
  listGiftcardBrands,
  listHandwritingStyles,
  listOrderItems,
  listTemplates,
  manageMailingLists,
  manageOrders,
  manageRecipients,
  manageSubAccounts,
  radiusSearch,
  sendGiftcard,
  sendLetter,
  sendNotecard,
  sendPostcard
} from './tools';
import { mailEvents, mailTriggers } from './triggers/events';
export let provider = Slate.create({
  spec,
  tools: [
    sendPostcard,
    sendNotecard,
    sendLetter,
    sendGiftcard,
    manageRecipients,
    manageMailingLists,
    manageOrders,
    listTemplates,
    listHandwritingStyles,
    listGiftcardBrands,
    manageSubAccounts,
    radiusSearch,
    estimateMailer,
    listCreatives,
    getCreative,
    listOrderItems,
    countRadiusSearch
  ],
  triggerGroups: [mailEvents],
  triggers: mailTriggers
});
