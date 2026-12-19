import { toolCategory } from 'slates';
import { financeTools, hcmTools, procurementTools, receivablesTools, scmTools } from './tools';

export let toolCategories = [
  toolCategory({
    key: 'financials',
    name: 'Financials',
    description:
      'Business units, payables invoices with lines, installments, distributions, holds, and attachments, plus receivables customer accounts, sites, receipts, and invoices.',
    tools: [...Object.values(financeTools), ...Object.values(receivablesTools)]
  }),
  toolCategory({
    key: 'procurement',
    name: 'Procurement',
    description:
      'Suppliers, supplier sites, purchase orders, purchase requisitions, draft purchase orders, buyers, requesters, and purchasing setup.',
    tools: Object.values(procurementTools)
  }),
  toolCategory({
    key: 'hcm',
    name: 'Human Capital Management',
    description:
      'Workers, work relationships, assignments, managers, departments, jobs, and locations.',
    tools: Object.values(hcmTools)
  }),
  toolCategory({
    key: 'scm',
    name: 'Supply Chain Management',
    description:
      'Inventory organizations, items, on-hand quantities, reservations, sales orders, and receiving transactions.',
    tools: Object.values(scmTools)
  })
];
