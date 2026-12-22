import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import { deliveredRecordEvent, recordOutput } from './event-schemas';
import { recordEvents } from './record-trigger-group';

export { recordEvents };

export const recordTriggers = [
  {
    key: 'record_created',
    name: 'Record Created',
    type: 'record.created',
    description: 'When an Attio record is created.'
  },
  {
    key: 'record_updated',
    name: 'Record Updated',
    type: 'record.updated',
    description: 'When an attribute on an Attio record changes.'
  },
  {
    key: 'record_deleted',
    name: 'Record Deleted',
    type: 'record.deleted',
    description: 'When an Attio record is deleted.'
  }
].map(({ type, ...definition }) =>
  SlateTrigger.create(spec, definition)
    .triggerGroup(recordEvents)
    .input(deliveredRecordEvent)
    .output(recordOutput)
    .eventAttributes(['workspaceId', 'objectId', 'recordId', 'attributeId'])
    .matches(payload => {
      const event = deliveredRecordEvent.safeParse(payload);
      return event.success && event.data.event.event_type === type;
    })
    .map(async ({ input: { deliveryEventId, event } }) => ({
      type: event.event_type,
      id: deliveryEventId,
      output: {
        workspaceId: event.id.workspace_id,
        objectId: event.id.object_id,
        recordId: event.id.record_id,
        attributeId: event.id.attribute_id,
        actor: event.actor
      }
    }))
    .build()
);
