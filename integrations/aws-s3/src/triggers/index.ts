import { SlateTrigger } from 'slates';
import { spec } from '../spec';
import {
  createdOutput,
  deleteMarkerCreatedEvent,
  objectVersionEventId,
  versionCreatedEvent,
  versionOutput
} from './event-schemas';
import { objectVersionEvents } from './object-version-trigger-group';

export { objectVersionEvents };

export const objectVersionCreated = SlateTrigger.create(spec, {
  key: 'object_version_created',
  name: 'S3 Object Version Created',
  description: 'A new object version was observed under the watched prefix.'
})
  .triggerGroup(objectVersionEvents)
  .input(versionCreatedEvent)
  .output(createdOutput)
  .eventAttributes(['bucketName', 'objectKey', 'versionId'])
  .matches(payload => versionCreatedEvent.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: objectVersionEventId({ type, ...output }),
    output
  }))
  .build();

export const objectDeleteMarkerCreated = SlateTrigger.create(spec, {
  key: 'object_delete_marker_created',
  name: 'S3 Delete Marker Created',
  description: 'A new delete marker was observed under the watched prefix.'
})
  .triggerGroup(objectVersionEvents)
  .input(deleteMarkerCreatedEvent)
  .output(versionOutput)
  .eventAttributes(['bucketName', 'objectKey', 'versionId'])
  .matches(payload => deleteMarkerCreatedEvent.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: objectVersionEventId({ type, ...output }),
    output
  }))
  .build();
