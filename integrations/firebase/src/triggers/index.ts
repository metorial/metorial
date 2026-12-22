import { SlateTrigger } from '@slates/provider';
import { firebaseActionScopes } from '../scopes';
import { spec } from '../spec';
import { remoteConfigEventId, remoteConfigEventSchema } from './event-schemas';
import { remoteConfigEvents } from './remote-config-trigger-group';

let remoteConfigTrigger = (
  key: 'remote_config_published' | 'remote_config_rolled_back',
  name: string,
  description: string,
  type: 'remote_config.published' | 'remote_config.rolled_back'
) =>
  SlateTrigger.create(spec, { key, name, description })
    .triggerGroup(remoteConfigEvents)
    .scopes(firebaseActionScopes.getRemoteConfig)
    .input(remoteConfigEventSchema)
    .output(remoteConfigEventSchema)
    .eventAttributes(['projectId', 'versionNumber', 'updateType'])
    .matches(payload => {
      let parsed = remoteConfigEventSchema.safeParse(payload);
      if (!parsed.success) return false;
      return (
        (parsed.data.updateType === 'ROLLBACK') === (type === 'remote_config.rolled_back')
      );
    })
    .map(async ctx => ({ type, id: remoteConfigEventId(ctx.input), output: ctx.input }))
    .build();

export let triggerGroups = [remoteConfigEvents];
export let triggers = [
  remoteConfigTrigger(
    'remote_config_published',
    'Remote Config Published',
    'A client Remote Config template version was published.',
    'remote_config.published'
  ),
  remoteConfigTrigger(
    'remote_config_rolled_back',
    'Remote Config Rolled Back',
    'A client Remote Config template was rolled back to a previous version.',
    'remote_config.rolled_back'
  )
];
