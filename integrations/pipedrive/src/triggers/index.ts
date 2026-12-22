import { SlateTrigger } from '@slates/provider';
import { spec } from '../spec';
import { dealEvents } from './deal-trigger-group';
import { dealEvent, dealOutput } from './event-schemas';

export { dealEvents };

export const dealTriggers = [
  {
    key: 'deal_created',
    name: 'Deal Created',
    action: 'create',
    type: 'deal.created',
    description: 'When a Pipedrive deal is created.'
  },
  {
    key: 'deal_updated',
    name: 'Deal Updated',
    action: 'change',
    type: 'deal.updated',
    description: 'When a Pipedrive deal changes.'
  },
  {
    key: 'deal_deleted',
    name: 'Deal Deleted',
    action: 'delete',
    type: 'deal.deleted',
    description: 'When a Pipedrive deal is deleted.'
  }
].map(({ action, type, ...definition }) =>
  SlateTrigger.create(spec, definition)
    .triggerGroup(dealEvents)
    .input(dealEvent)
    .output(dealOutput)
    .eventAttributes(['companyId', 'dealId', 'status', 'pipelineId', 'stageId'])
    .matches(payload => {
      const event = dealEvent.safeParse(payload);
      return event.success && event.data.meta.action === action;
    })
    .map(async ({ input: { meta, data, previous } }) => {
      const deal = data ?? previous;
      return {
        type,
        id: meta.id,
        output: {
          companyId: meta.company_id,
          dealId: meta.entity_id,
          actorId: meta.user_id,
          occurredAt: meta.timestamp,
          title: deal?.title,
          status: deal?.status,
          pipelineId: deal?.pipeline_id,
          stageId: deal?.stage_id,
          deal: data,
          previous
        }
      };
    })
    .build()
);
