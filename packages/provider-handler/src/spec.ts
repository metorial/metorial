import { badRequestError, notFoundError, ServiceError } from '@lowerdeck/error';
import type {
  SlateAuthenticationMethod,
  SlatesAction,
  SlateAdapter as SlatesAdapter,
  SlatesToolCategory,
  SlatesTriggerGroup
} from '@slates/proto';
import {
  slatesEventAttributeSchemaKey,
  slatesSelectionOptionsLinkedSchemaKey,
  slatesSelectionOptionsSchemaKey
} from '@slates/proto';
import {
  getDiscoveryCredentialsSchema,
  getDiscoveryInputSchema,
  type Slate,
  type SlateAdapter,
  SlateDefaultPollingIntervalSeconds,
  type SlateToolCategory,
  type SlateTrigger,
  type SlateTriggerGroupSelectionOptionsSources
} from '@slates/provider';
import type z from 'zod';
import { toJsonSchema } from './validation';

export let getAuthMethod = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  authenticationMethodId: string
) => {
  let authMethod = slate.spec.auth.authStack.find(m => m.key === authenticationMethodId);
  if (!authMethod) {
    throw new ServiceError(
      badRequestError({
        message: `Invalid authentication method ID: ${authenticationMethodId}`
      })
    );
  }

  return authMethod;
};

export let mapAuthMethod = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  m: ReturnType<typeof getAuthMethod<ConfigType, AuthType>>
): SlateAuthenticationMethod => {
  let credentialsSchema = getDiscoveryCredentialsSchema(m);
  let inputInheritance = 'inputInheritance' in m ? m.inputInheritance : undefined;

  return {
    id: m.key,
    name: m.name,
    type: m.type,

    scopes:
      'scopes' in m
        ? m.scopes.map(s => ({
            id: s.scope,
            title: s.title,
            description: s.description
          }))
        : undefined,

    adapters: 'adapters' in m ? m.adapters : undefined,

    ...('syncTokensAcrossConnections' in m && m.syncTokensAcrossConnections
      ? { syncTokensAcrossConnections: true }
      : {}),

    inputSchema: toJsonSchema(getDiscoveryInputSchema(m)),
    outputSchema: toJsonSchema(slate.spec.auth.outputSchema),
    ...(credentialsSchema ? { credentialsSchema: toJsonSchema(credentialsSchema) } : {}),
    ...(inputInheritance && inputInheritance.length > 0 ? { inputInheritance } : {}),

    capabilities: {
      getDefaultInput: { enabled: !!('getDefaultInput' in m && m.getDefaultInput) },
      handleTokenRefresh: {
        enabled: !!('handleTokenRefresh' in m && m.handleTokenRefresh)
      },
      handleChangedInput: {
        enabled: !!m.onInputChanged
      },
      getProfile: { enabled: !!m.getProfile },
      ...('adminSetup' in m && m.adminSetup
        ? { adminSetup: { enabled: true, required: m.adminSetup.required === true } }
        : {})
    },

    docs: m.docs ?? []
  };
};

export let getAction = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  actionId: string
) => {
  let action = (slate.actions ?? []).find(m => m.key === actionId);
  if (!action) {
    throw new ServiceError(notFoundError(`action`, actionId));
  }

  return action;
};

export let getAdapter = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  adapterId: string
) => {
  let adapter = (slate.adapters ?? []).find(m => m.id === adapterId);
  if (!adapter) {
    throw new ServiceError(notFoundError(`adapter`, adapterId));
  }

  return adapter;
};

export let mapAdapter = <ConfigType extends {}, AuthType extends {}>(
  adapter: SlateAdapter<ConfigType, AuthType>
): SlatesAdapter => ({
  id: adapter.id,
  name: adapter.name,
  capabilities: adapter.capabilities ?? []
});

export let getActionWithType = <
  Type extends 'tool' | 'trigger',
  ConfigType extends {},
  AuthType extends {}
>(
  slate: Slate<ConfigType, AuthType>,
  type: Type,
  actionId: string
): ReturnType<typeof getAction<ConfigType, AuthType>> & { type: Type } => {
  let action = getAction(slate, actionId);
  if (action.type !== type) {
    throw new ServiceError(
      badRequestError({
        message: `Action with ID ${actionId} is not of type ${type}`
      })
    );
  }

  return action as any;
};

export let mapAction = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  a: ReturnType<typeof getAction<ConfigType, AuthType>>
): SlatesAction => {
  let base = {
    id: a.key,
    name: a.name,
    description: a.description,
    instructions: a.instructions,
    constraints: a.constraints,
    tags: a.tags,
    metadata: a.metadata,
    scopes: a.scopes,
    authMethods: a.authMethods,
    docs: a.docs ?? [],
    ...(a.adapter ? { adapter: a.adapter } : {}),

    inputSchema: toJsonSchema(a.inputSchema),
    outputSchema: toJsonSchema(a.outputSchema)
  };

  if (a.type === 'tool') {
    let toolCategoryIds = slate.getToolCategoryKeys?.(a.key) ?? [];

    return {
      ...base,
      type: 'action.tool',
      capabilities: {},
      isPublic: a.isPublic,
      ...(toolCategoryIds.length ? { toolCategoryIds } : {})
    };
  }

  return {
    ...base,
    outputSchema: markEventAttributes(base.outputSchema, a.eventAttributes ?? []),
    type: 'action.trigger',
    capabilities: {},
    triggerGroupId: a.triggerGroup.key
  };
};

let markEventAttributes = (schema: Record<string, any>, fields: string[]) => {
  if (!fields.length) return schema;

  let properties: Record<string, any> = { ...schema.properties };
  for (let field of fields) {
    properties[field] = { ...properties[field], [slatesEventAttributeSchemaKey]: true };
  }

  return { ...schema, properties };
};

export let isMappableTrigger = <ConfigType extends {}, AuthType extends {}>(
  action: Slate<ConfigType, AuthType>['actions'][number]
): boolean => action.type !== 'trigger' || !!action.triggerGroup;

export let getMappableAction = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  actionId: string
) => {
  let action = getAction(slate, actionId);
  if (!isMappableTrigger(action)) {
    throw new ServiceError(notFoundError(`action`, actionId));
  }

  return action;
};

export let getExposedActions = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  includeAdapterActions: boolean
) =>
  (slate.actions ?? []).filter(
    action => isMappableTrigger(action) && (includeAdapterActions || !action.adapter)
  );

export let getExposedAction = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  actionId: string,
  includeAdapterActions: boolean
) => {
  let action = getMappableAction(slate, actionId);
  if (action.adapter && !includeAdapterActions) {
    throw new ServiceError(notFoundError(`action`, actionId));
  }

  return action;
};

export let getTriggerGroup = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  triggerGroupId: string
) => {
  let group = (slate.triggerGroups ?? []).find(g => g.key === triggerGroupId);
  if (!group) {
    throw new ServiceError(notFoundError(`trigger_group`, triggerGroupId));
  }

  return group;
};

export let getOptionList = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  optionListId: string
) => {
  let list = (slate.optionLists ?? []).find(l => l.key === optionListId);
  if (!list) {
    throw new ServiceError(
      badRequestError({ message: `Invalid option list ID: ${optionListId}` })
    );
  }

  return list;
};

export let getTriggersForGroup = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  triggerGroupId: string
): SlateTrigger<ConfigType, AuthType, any, any>[] =>
  (slate.actions ?? []).filter(
    (action): action is SlateTrigger<ConfigType, AuthType, any, any> =>
      action.type === 'trigger' && action.triggerGroup?.key === triggerGroupId
  );

export let getExposedTriggerGroups = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  includeAdapterActions: boolean
) => {
  let triggerGroupIds = new Set(
    getExposedActions(slate, includeAdapterActions).flatMap(action =>
      action.type === 'trigger' && action.triggerGroup ? [action.triggerGroup.key] : []
    )
  );

  return (slate.triggerGroups ?? []).filter(group => triggerGroupIds.has(group.key));
};

export let evaluateTriggerMatches = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  triggerGroupId: string,
  payload: unknown
): string[] =>
  getTriggersForGroup(slate, triggerGroupId)
    .filter(trigger => trigger.matches(payload))
    .map(trigger => trigger.key);

export let getWebhookAutoRegistration = <ConfigType extends {}, AuthType extends {}>(
  group: ReturnType<typeof getTriggerGroup<ConfigType, AuthType>>
) => {
  if (group.source !== 'webhook' || !group.webhook?.autoRegistration) {
    throw new ServiceError(
      badRequestError({
        message: `Trigger group does not support webhook auto-registration: ${group.key}`
      })
    );
  }

  return group.webhook.autoRegistration;
};

export let getWebhookManualRegistration = <ConfigType extends {}, AuthType extends {}>(
  group: ReturnType<typeof getTriggerGroup<ConfigType, AuthType>>
) => {
  let registration =
    group.source === 'webhook'
      ? (group.webhook?.manualRegistration ?? group.webhook?.deliveryConfig)
      : undefined;
  if (!registration) {
    throw new ServiceError(
      badRequestError({
        message: `Trigger group does not support manual webhook registration: ${group.key}`
      })
    );
  }

  return registration;
};

export let getWebhookDeliveryConfig = <ConfigType extends {}, AuthType extends {}>(
  group: ReturnType<typeof getTriggerGroup<ConfigType, AuthType>>
) => {
  if (group.source !== 'webhook' || !group.webhook?.deliveryConfig) {
    throw new ServiceError(
      badRequestError({
        message: `Trigger group does not support webhook delivery authentication: ${group.key}`
      })
    );
  }

  return group.webhook.deliveryConfig;
};

let mapWebhookConfigSchemas = (config: {
  userConfigSchema: z.ZodType<any>;
  fullConfigSchema: z.ZodType<any>;
}) => ({
  userConfigSchema: toJsonSchema(config.userConfigSchema),
  fullConfigSchema: toJsonSchema(config.fullConfigSchema)
});

export let mapToolCategory = (category: SlateToolCategory): SlatesToolCategory => ({
  id: category.key,
  name: category.name,
  description: category.description,
  imageUrl: category.imageUrl
});

// Like trigger groups, a category is only listed when the hub can see one of its tools.
export let getExposedToolCategories = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  includeAdapterActions: boolean
) => {
  let exposedCategoryKeys = new Set(
    getExposedActions(slate, includeAdapterActions)
      .filter(action => action.type === 'tool')
      .flatMap(action => slate.getToolCategoryKeys?.(action.key) ?? [])
  );

  return (slate.toolCategories ?? []).filter(category =>
    exposedCategoryKeys.has(category.key)
  );
};

let markSelectionOptions = (
  schema: Record<string, any>,
  sources: Record<string, SlateTriggerGroupSelectionOptionsSources<any, any>> | undefined
) => {
  let entries = Object.entries(sources ?? {});
  if (!entries.length) return schema;

  let properties: Record<string, any> = { ...schema.properties };
  for (let [field, source] of entries) {
    properties[field] = {
      ...properties[field],
      ...(source.list ? { [slatesSelectionOptionsSchemaKey]: true } : {}),
      ...(source.linked
        ? {
            [slatesSelectionOptionsLinkedSchemaKey]: {
              slate: source.linked.slate,
              optionList: source.linked.optionList,
              params: source.linked.params ?? {}
            }
          }
        : {})
    };
  }

  return { ...schema, properties };
};

export let mapTriggerGroup = <ConfigType extends {}, AuthType extends {}>(
  group: ReturnType<typeof getTriggerGroup<ConfigType, AuthType>>
): SlatesTriggerGroup => ({
  id: group.key,
  name: group.name,
  description: group.description,
  metadata: group.metadata,
  ...(group.selectionSchema
    ? {
        selectionSchema: markSelectionOptions(
          toJsonSchema(group.selectionSchema, 'input'),
          group.selectionOptions
        )
      }
    : {}),
  invocation:
    group.source === 'polling'
      ? {
          type: 'polling',
          intervalSeconds: group.polling?.intervalSeconds ?? SlateDefaultPollingIntervalSeconds
        }
      : group.source === 'gateway'
        ? { type: 'gateway' }
        : {
            type: 'webhook',
            ...(group.webhook?.expandWebhook ? { supportsExpansion: true } : {}),
            ...(group.webhook?.autoRegistration?.webhookRenew
              ? { supportsRenewal: true }
              : {}),
            ...(group.webhook?.reconcileIntervalSeconds !== undefined
              ? { reconcileIntervalSeconds: group.webhook.reconcileIntervalSeconds }
              : {}),
            registration: group.webhook?.manualRegistration
              ? {
                  mode: 'manual',
                  ...mapWebhookConfigSchemas(group.webhook.manualRegistration)
                }
              : {
                  mode: 'auto',
                  ...(group.webhook?.deliveryConfig
                    ? {
                        deliveryConfig: mapWebhookConfigSchemas(group.webhook.deliveryConfig)
                      }
                    : {})
                }
          }
});
