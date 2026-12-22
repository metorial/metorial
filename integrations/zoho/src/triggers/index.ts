import { allOf, anyOf, SlateTrigger } from 'slates';
import { spec } from '../spec';
import { crmDealEvents } from './crm-deal-trigger-group';
import { dealOutput, observedDealEvent } from './event-schemas';

export { crmDealEvents };

const crmDealScopes = allOf(
  'ZohoCRM.coql.READ',
  anyOf('ZohoCRM.org.READ', 'ZohoCRM.org.ALL'),
  anyOf(
    'ZohoCRM.modules.ALL',
    'ZohoCRM.modules.READ',
    'ZohoCRM.modules.deals.ALL',
    'ZohoCRM.modules.deals.READ'
  )
);

export const crmDealTriggers = [
  {
    key: 'crm_deal_created',
    name: 'CRM Deal Created',
    type: 'crm.deal.created',
    description: 'When a newly created Zoho CRM deal is observed.'
  },
  {
    key: 'crm_deal_updated',
    name: 'CRM Deal Updated',
    type: 'crm.deal.updated',
    description: 'When the latest modification of a Zoho CRM deal is observed.'
  }
].map(({ type, ...definition }) =>
  SlateTrigger.create(spec, definition)
    .triggerGroup(crmDealEvents)
    .scopes(crmDealScopes)
    .input(observedDealEvent)
    .output(dealOutput)
    .eventAttributes(['organizationId', 'dealId', 'stage'])
    .matches(payload => {
      const event = observedDealEvent.safeParse(payload);
      return event.success && event.data.type === type;
    })
    .map(async ({ input }) => ({ type: input.type, id: input.eventId, output: input.deal }))
    .build()
);
