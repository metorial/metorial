import { toolCategory } from 'slates';
import {
  type DynamicsSubserviceKey,
  dynamicsSubservices,
  getSubserviceForActionKey
} from './subservices';

let categoryDescriptions: Record<DynamicsSubserviceKey, string> = {
  dataverse:
    'Generic Dataverse records, FetchXML queries, search, file columns, relationships, batch requests, metadata, and custom actions and functions.',
  sales:
    'Leads, opportunities, accounts, contacts, and other Dynamics 365 Sales records, including lead qualification and opportunity closing.',
  customer_service:
    'Cases, queues, queue items, and related records in Dynamics 365 Customer Service, including case workflows and note attachments.',
  field_service:
    'Work orders, bookings, and related records in Dynamics 365 Field Service, including scheduling and work order lifecycle changes.',
  contact_center:
    'Conversations, transcripts, and representative availability in Dynamics 365 Contact Center.',
  customer_insights:
    'Unified customer profile tables, records, and segment member exports in Dynamics 365 Customer Insights.',
  finance:
    'Legal entities, chart of accounts, ledger entries, journals, customers, vendors, vendor invoices, and data management packages in Dynamics 365 Finance.',
  supply_chain:
    'Products, released products, inventory on hand, warehouses, purchase and sales orders, shipments, and receipts in Dynamics 365 Supply Chain Management.',
  project_operations:
    'Projects, tasks, schedules, resource assignments, time entries, expenses, contracts, actuals, invoices, and finance handoff in Dynamics 365 Project Operations.',
  commerce:
    'Channels, stores, catalogs, products, prices, inventory, customers, carts, and orders through the Dynamics 365 Commerce Retail Server.',
  human_resources:
    'Workers, employees, positions, jobs, departments, leave, compensation plans, and benefit enrollments in Dynamics 365 Human Resources.',
  business_central:
    'Companies, customers, vendors, sales and purchase invoices, items, accounts, general ledger entries, journals, and document attachments in Dynamics 365 Business Central.'
};

type CategoryTools = Parameters<typeof toolCategory>[0]['tools'];

export let createToolCategories = (tools: CategoryTools) =>
  dynamicsSubservices
    .map(subservice => ({
      subservice,
      members: tools.filter(
        tool => getSubserviceForActionKey(tool.key)?.key === subservice.key
      )
    }))
    .filter(({ members }) => members.length > 0)
    .map(({ subservice, members }) =>
      toolCategory({
        key: subservice.key,
        name:
          subservice.key === 'dataverse'
            ? 'Microsoft Dataverse'
            : `Dynamics 365 ${subservice.displayName}`,
        description: categoryDescriptions[subservice.key],
        tools: members
      })
    );
