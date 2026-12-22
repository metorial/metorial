import { Slate } from 'slates';
import { spec } from './spec';
import {
  getCustomerTool,
  getFormTool,
  getPaymentTool,
  listCustomersTool,
  listFormsTool,
  listPaymentsTool
} from './tools';
import { paymentCreated, payments, planCreated, plans } from './triggers/billing';
export let provider = Slate.create({
  spec,
  tools: [
    listFormsTool,
    getFormTool,
    listPaymentsTool,
    getPaymentTool,
    listCustomersTool,
    getCustomerTool
  ],
  triggerGroups: [payments, plans],
  triggers: [paymentCreated, planCreated]
});
