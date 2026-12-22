import { Slate } from 'slates';
import { toolCategories } from './categories';
import { spec } from './spec';
import {
  financeTools,
  hcmTools,
  procurementTools,
  receivablesTools,
  scmTools,
  whoAmITool
} from './tools';
import { purchaseOrderCreated, purchaseOrderEvents } from './triggers/purchase-orders';

export let provider = Slate.create({
  spec,
  tools: [
    whoAmITool,
    ...Object.values(procurementTools),
    ...Object.values(financeTools),
    ...Object.values(receivablesTools),
    ...Object.values(hcmTools),
    ...Object.values(scmTools)
  ],
  triggerGroups: [purchaseOrderEvents],
  triggers: [purchaseOrderCreated],
  toolCategories
});
