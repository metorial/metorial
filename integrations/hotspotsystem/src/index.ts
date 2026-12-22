import { Slate } from 'slates';
import { spec } from './spec';
import {
  listCustomers,
  listLocations,
  listSubscribers,
  listTransactions,
  listVouchers,
  verifyCredentials
} from './tools';
import { activity, activityTriggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listLocations,
    listCustomers,
    listSubscribers,
    listVouchers,
    listTransactions,
    verifyCredentials
  ],
  triggerGroups: [activity],
  triggers: activityTriggers
});
