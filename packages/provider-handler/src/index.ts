import {
  badRequestError,
  notFoundError,
  preconditionFailedError,
  ServiceError
} from '@lowerdeck/error';
import {
  createSlatesProviderProtoHandler,
  SLATES_PROTOCOL_VERSION,
  type SlatesMessageAuthAdminCallbackHandleRequest,
  type SlatesMessageAuthAuthorizationUrlGetRequest,
  type SlatesMessageTriggerGroupWebhookProcessRequest,
  type SlatesParticipant,
  type SlatesRuntimeInfo,
  slatesHealthCheckResult,
  slatesTriggerGroupWebhookDeliveryAuthentication,
  slatesTriggerGroupWebhookExpansionResult,
  slatesTriggerGroupWebhookRegistrationResult
} from '@slates/proto';
import {
  AuthConfigSecretRedactor,
  redactUrlAttachmentSecrets,
  resolveInputSchema,
  runWithContext,
  type Slate,
  type SlateAttachment,
  SlateContext,
  type SlateHealthCheckResult,
  type SlateLiveInvocationInfo,
  SlateLogger,
  type SlateLogListener,
  SlatePublicContext,
  type SlateRuntimeInfo,
  type SlateTriggerGroup,
  uploadAttachmentDirect
} from '@slates/provider';
import { extractEventAttributes } from './eventAttributes';
import { PQueue } from './pQueue';
import {
  evaluateTriggerMatches,
  getActionWithType,
  getAdapter,
  getAuthMethod,
  getExposedAction,
  getExposedActions,
  getExposedToolCategories,
  getExposedTriggerGroups,
  getOptionList,
  getTriggerGroup,
  getWebhookAutoRegistration,
  getWebhookDeliveryConfig,
  getWebhookManualRegistration,
  isMappableTrigger,
  mapAction,
  mapAdapter,
  mapAuthMethod,
  mapToolCategory,
  mapTriggerGroup
} from './spec';
import { State } from './state';
import { toJsonSchema, validate } from './validation';
import { serializeWebhookHttpResponse } from './webhook';

let DEFAULT_MAX_ATTACHMENT_SIZE_BYTES = 100_000_000;

let validateTriggerGroupSelection = (
  group: SlateTriggerGroup<any, any>,
  selection: Record<string, any> | undefined
) =>
  group.selectionSchema
    ? validate(
        group.selectionSchema,
        selection === undefined ? {} : selection,
        'trigger_group.selection',
        `Invalid selection for trigger group "${group.key}"`
      )
    : (selection ?? {});

let validateWebhookRegistration = (result: unknown) =>
  validate(
    slatesTriggerGroupWebhookRegistrationResult,
    result,
    'trigger_group.webhook.registration',
    'Webhook registration returned an invalid result'
  );

let toWebhookRequest = (
  params: Pick<
    SlatesMessageTriggerGroupWebhookProcessRequest['params'],
    'url' | 'method' | 'headers' | 'body'
  >
) =>
  new Request(params.url, {
    method: params.method,
    headers: params.headers,
    body: params.body ? Uint8Array.from(atob(params.body.content), c => c.charCodeAt(0)) : null
  });

let routeAttachmentsThroughDirectUpload = async (
  attachments: SlateAttachment[] | undefined,
  live: SlateLiveInvocationInfo | null
): Promise<SlateAttachment[] | undefined> => {
  if (!attachments || attachments.length === 0 || !live) return attachments;

  let contentEntries = attachments
    .map((attachment, index) => ({ attachment, index }))
    .filter(entry => entry.attachment.content.type === 'content');
  if (contentEntries.length === 0) return attachments;

  let queue = new PQueue({ concurrency: 10 });
  let replacements = new Map<number, SlateAttachment | null>();

  await Promise.all(
    contentEntries.map(entry =>
      queue.add(async () => {
        try {
          let body =
            entry.attachment.content.type === 'content'
              ? entry.attachment.content.encoding === 'base64'
                ? Buffer.from(entry.attachment.content.content, 'base64')
                : Buffer.from(entry.attachment.content.content, 'utf-8')
              : Buffer.alloc(0);

          replacements.set(
            entry.index,
            await uploadAttachmentDirect({
              live,
              mimeType: entry.attachment.mimeType,
              body
            })
          );
        } catch {
          // Upload failed or was interrupted -- we simply don't have this attachment, not a
          // failed tool call.
          replacements.set(entry.index, null);
        }
      })
    )
  );

  return attachments
    .map((attachment, index) =>
      replacements.has(index) ? replacements.get(index) : attachment
    )
    .filter((a): a is SlateAttachment => a != null);
};

let isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

let getObjectKeyCount = (value: unknown) =>
  isRecord(value) ? Object.keys(value).length : undefined;

let DOWNLOAD_ATTACHMENT_URL_KEYS = new Set([
  'downloadUrl',
  'fileUrl',
  'temporaryDownloadUrl',
  'webContentLink'
]);

let isAttachmentUrl = (value: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(value);

let collectOutputUrlAttachments = (
  value: unknown,
  seen = new Set<string>()
): SlateAttachment[] => {
  if (Array.isArray(value)) {
    return value.flatMap(item => collectOutputUrlAttachments(item, seen));
  }

  if (!isRecord(value)) {
    return [];
  }

  let attachments: SlateAttachment[] = [];

  for (let [key, nestedValue] of Object.entries(value)) {
    if (
      DOWNLOAD_ATTACHMENT_URL_KEYS.has(key) &&
      typeof nestedValue === 'string' &&
      nestedValue.length > 0 &&
      isAttachmentUrl(nestedValue) &&
      !seen.has(nestedValue)
    ) {
      seen.add(nestedValue);
      attachments.push({
        content: {
          type: 'url',
          url: nestedValue
        }
      });
      continue;
    }

    attachments.push(...collectOutputUrlAttachments(nestedValue, seen));
  }

  return attachments;
};

let mergeAttachments = (
  explicitAttachments: SlateAttachment[] | undefined,
  output: unknown
): SlateAttachment[] | undefined => {
  let attachments = [...(explicitAttachments ?? [])];
  let seen = new Set(attachments.map(attachment => JSON.stringify(attachment)));

  for (let attachment of collectOutputUrlAttachments(output)) {
    let key = JSON.stringify(attachment);
    if (seen.has(key)) continue;
    seen.add(key);
    attachments.push(attachment);
  }

  return attachments.length > 0 ? attachments : undefined;
};

let toErrorMetadata = (error: unknown) => {
  if (error instanceof Error) {
    return {
      errorName: error.name,
      errorMessage: error.message,
      errorStack: error.stack
    };
  }

  return {
    errorValue: String(error)
  };
};

let formatEntityLabel = (name: string, key: string) => `"${name}" (${key})`;

// biome-ignore lint/suspicious/noConfusingVoidType: health checks may resolve without a result
let normalizeHealthResult = (result: SlateHealthCheckResult | void) =>
  validate(
    slatesHealthCheckResult,
    { ...result, status: result?.status ?? 'healthy' },
    'output',
    'Invalid health check result'
  );
let resolveTraceMessage = <ResultType>(
  message: string | ((result: ResultType) => string),
  result: ResultType
) => (typeof message === 'function' ? message(result) : message);

// Build fails if SlateRuntimeInfo drifts from the proto schema.
true satisfies [SlateRuntimeInfo, SlatesRuntimeInfo] extends [
  SlatesRuntimeInfo,
  SlateRuntimeInfo
]
  ? true
  : false;

export let createProviderHandler = <ConfigType extends {}, AuthType extends {}>(
  slate: Slate<ConfigType, AuthType>,
  listeners: SlateLogListener[]
) =>
  createSlatesProviderProtoHandler(async manager => {
    let protocol = new State<string | null>(null);
    let participants = new State<SlatesParticipant[] | null>(null);

    let auth = new State<{ authenticationMethodId: string; output: AuthType } | null>(null);
    let config = new State<{ value: ConfigType } | null>(null);
    let session = new State<{ id: string; state: any } | null>(null);

    let hubCapabilities = new State<{
      attachments?: { directUpload?: { enabled: boolean; maxAttachmentSizeBytes?: number } };
      adapters?: boolean;
      triggers?: boolean;
    } | null>(null);
    let liveInvocation = new State<Pick<SlateLiveInvocationInfo, 'token' | 'baseUrl'> | null>(
      null
    );
    let runtimeInfo = new State<SlateRuntimeInfo | null>(null);

    let getLiveInvocation = (): SlateLiveInvocationInfo | null => {
      let directUpload = hubCapabilities.get()?.attachments?.directUpload;
      let live = liveInvocation.get();

      if (!directUpload?.enabled || !live) return null;

      return {
        ...live,
        maxAttachmentSizeBytes:
          directUpload.maxAttachmentSizeBytes ?? DEFAULT_MAX_ATTACHMENT_SIZE_BYTES
      };
    };

    let supportsTriggerGroups = () => !!hubCapabilities.get()?.triggers;
    let supportsAdapters = () => !!hubCapabilities.get()?.adapters;

    let logger = new SlateLogger(listeners);
    let providerTrace = {
      providerId: slate.spec.key,
      providerName: slate.spec.name
    };

    let traceProviderCall = async <ResultType>(
      trace: {
        component: 'config' | 'auth' | 'action' | 'health';
        functionName: string;
        message: string;
        successMessage: string | ((result: ResultType) => string);
        errorMessage?: string;
        metadata?: Record<string, unknown>;
        onSuccess?: (result: ResultType) => Record<string, unknown> | undefined;
      },
      handler: () => Promise<ResultType>
    ): Promise<ResultType> => {
      let startedAt = Date.now();

      logger.info({
        ...providerTrace,
        ...trace.metadata,
        component: trace.component,
        functionName: trace.functionName,
        phase: 'start',
        message: trace.message
      });

      try {
        let result = await handler();
        let successMessage = resolveTraceMessage(trace.successMessage, result);

        logger.info({
          ...providerTrace,
          ...trace.metadata,
          ...(trace.onSuccess?.(result) ?? {}),
          component: trace.component,
          functionName: trace.functionName,
          phase: 'success',
          durationMs: Date.now() - startedAt,
          message: successMessage
        });

        return result;
      } catch (error) {
        logger.error({
          ...providerTrace,
          ...trace.metadata,
          ...toErrorMetadata(error),
          component: trace.component,
          functionName: trace.functionName,
          phase: 'error',
          durationMs: Date.now() - startedAt,
          message:
            trace.errorMessage ??
            `${typeof trace.successMessage === 'string' ? trace.successMessage : trace.message} failed`
        });
        throw error;
      }
    };

    let getContextBasic = () => {
      let currentProtocol = protocol.get();
      let currentParticipants = participants.get();

      if (!currentProtocol || !currentParticipants) {
        throw new ServiceError(
          preconditionFailedError({
            message: 'Connection context has not been initialized'
          })
        );
      }

      return {
        protocol: currentProtocol,
        participants: currentParticipants
      };
    };

    let getContextFull = () => {
      let basic = getContextBasic();

      let currentConfig = config.get();
      let currentSession = session.get();
      let currentAuth = auth.get();

      if (
        !currentConfig ||
        !currentSession ||
        (!currentAuth && slate.spec.auth.authStack.length > 0)
      ) {
        throw new ServiceError(
          preconditionFailedError({
            message: 'Session context has not been initialized'
          })
        );
      }

      return {
        ...basic,
        config: currentConfig.value,
        session: currentSession,
        auth: currentAuth
      };
    };

    let getAuthConfig = (): Record<string, any> => config.get()?.value ?? {};

    let parseConfigValue = (raw: unknown): ConfigType =>
      validate(
        slate.spec.config?.resolvedConfigSchema ?? slate.spec.configSchema,
        raw,
        'config',
        'Invalid configuration'
      );

    let parseAuthMethodInput = (
      authMethod: ReturnType<typeof getAuthMethod<ConfigType, AuthType>>,
      raw: unknown,
      authenticationMethodId: string
    ) => {
      if (!('inputSchema' in authMethod) || !authMethod.inputSchema) {
        return raw as Record<string, any>;
      }

      return validate(
        resolveInputSchema(authMethod.inputSchema),
        raw,
        'auth',
        `Invalid authentication input for method ID: ${authenticationMethodId}`
      );
    };

    let createContext = <ConfigType extends {}, InputType extends {}, AuthType extends {}>(
      config: ConfigType,
      input: InputType,
      auth: AuthType,
      liveInvocationInfo: SlateLiveInvocationInfo | null = null
    ) =>
      new SlateContext(
        config,
        input,
        auth,
        slate.spec as any,
        logger,
        liveInvocationInfo,
        runtimeInfo.get()
      );

    let getEmptyContext = () => createContext({}, {}, {});
    let getAuthContext = () => createContext(getAuthConfig(), {}, {});
    let withRequestTraces = <Result extends Record<string, any>>(
      context: SlatePublicContext<any>,
      result: Result
    ) => {
      let requestTraces = context.getHttpTraces();
      return requestTraces.length > 0 ? { ...result, requestTraces } : result;
    };

    let buildAuthorizationUrlContext = (
      params: SlatesMessageAuthAuthorizationUrlGetRequest['params'],
      input: Record<string, any> = params.input
    ) => ({
      redirectUri: params.redirectUri,
      state: params.state,
      input,
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      scopes: params.scopes,
      config: getAuthConfig()
    });

    let buildCallbackContext = (
      params: Omit<SlatesMessageAuthAdminCallbackHandleRequest['params'], 'code'>,
      input: Record<string, any> = params.input
    ) => ({
      state: params.state,
      redirectUri: params.redirectUri,
      input,
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      scopes: params.scopes,
      callbackParams: params.callbackParams || {},
      callbackState: params.callbackState || {},
      config: getAuthConfig()
    });

    let getTracedAuthorizationUrl = async (
      params: SlatesMessageAuthAuthorizationUrlGetRequest['params'],
      input: Record<string, any>,
      authenticationMethodName: string,
      trace: {
        functionName: string;
        message: string;
        successMessage: string;
        metadata?: Record<string, unknown>;
      },
      getAuthorizationUrl: (
        ctx: ReturnType<typeof buildAuthorizationUrlContext>
      ) => Promise<{ url: string; input?: any; callbackState?: Record<string, any> }>
    ) => {
      let context = getEmptyContext();
      let urlRes = await traceProviderCall(
        {
          component: 'auth',
          functionName: trace.functionName,
          message: trace.message,
          successMessage: trace.successMessage,
          metadata: {
            authenticationMethodId: params.authenticationMethodId,
            authenticationMethodName,
            scopeCount: params.scopes.length,
            inputKeyCount: getObjectKeyCount(input),
            ...trace.metadata
          },
          onSuccess: result => ({
            returnedInput: !!result.input,
            hasCallbackState: !!result.callbackState
          })
        },
        () =>
          runWithContext(context, () =>
            getAuthorizationUrl(buildAuthorizationUrlContext(params, input))
          )
      );

      return withRequestTraces(context, {
        authorizationUrl: urlRes.url,
        input: urlRes.input,
        callbackState: urlRes.callbackState
      });
    };

    manager.onNotification('slates/hello', async ({ params }) => {
      protocol.set(params.protocol);
    });

    manager.onNotification('slates/participant.set', async ({ params }) => {
      if (!protocol.get()) {
        throw new ServiceError(
          preconditionFailedError({ message: 'Connection protocol has not been initialized' })
        );
      }

      participants.set(params.participants);
    });

    manager.onNotification('slates/auth.set', async ({ params }) => {
      getContextBasic();
      getAuthMethod(slate, params.authenticationMethodId); // validate method ID

      let valRes = validate(
        slate.spec.authSchema,
        params.output,
        'auth',
        `Invalid authentication output for method ID: ${params.authenticationMethodId}`
      );

      auth.set({
        authenticationMethodId: params.authenticationMethodId,
        output: valRes
      });
    });

    manager.onNotification('slates/config.set', async ({ params }) => {
      getContextBasic();

      let value = parseConfigValue(params.config);

      config.set({ value });
    });

    manager.onNotification('slates/session.start', async ({ params }) => {
      getContextBasic();

      session.set({
        id: params.sessionId,
        state: params.state
      });
    });

    manager.onNotification('slates/hub.capabilities.set', async ({ params }) => {
      hubCapabilities.set(params.capabilities);
    });

    manager.onNotification('slates/hub.live_invocation.set', async ({ params }) => {
      liveInvocation.set({
        token: params.token,
        baseUrl: params.baseUrl
      });
    });

    manager.onNotification('slates/hub.runtime_info.set', async ({ params }) => {
      runtimeInfo.set(params.runtimeInfo);
    });

    manager.onRequest('slates/provider.capabilities.get', async () => ({
      capabilities: {
        hub: {
          capabilitiesNotification: true,
          liveInvocation: true,
          multipartUpload: true,
          runtimeInfo: true
        },
        provider: {
          triggerGroups:
            (slate.triggerGroups?.length ?? 0) > 0 &&
            (slate.actions ?? []).every(isMappableTrigger),
          toolCategories: (slate.toolCategories?.length ?? 0) > 0,
          healthCheck: !!slate.health?.check,
          publicHealthCheck: !!slate.health?.publicCheck
        }
      }
    }));

    manager.onRequest('slates/config.changed', async ({ params }) => {
      getContextBasic();

      let newConfig = parseConfigValue(params.newConfig);

      let configChanged = slate.spec.config.handlers.configChanged;
      if (!configChanged) {
        return { success: true, config: newConfig };
      }

      let previousConfig: ConfigType | null = null;
      if (params.previousConfig !== null) {
        let parsedPrev = resolveInputSchema(
          slate.spec.config?.resolvedConfigSchema ?? slate.spec.configSchema
        ).safeParse(params.previousConfig);
        previousConfig = parsedPrev.success
          ? parsedPrev.data
          : (params.previousConfig as ConfigType);
      }

      let context = getEmptyContext();
      let updatedConfig = await traceProviderCall<{ config?: ConfigType } | undefined>(
        {
          component: 'config',
          functionName: 'configChanged',
          message: 'Running config change handler',
          successMessage: 'Config change handler completed',
          metadata: {
            hasPreviousConfig: params.previousConfig !== null,
            newConfigKeyCount: getObjectKeyCount(newConfig)
          },
          onSuccess: result => ({
            returnedConfig: !!result?.config
          })
        },
        () =>
          runWithContext(context, async () =>
            configChanged({
              previousConfig,
              newConfig
            })
          )
      );

      return withRequestTraces(context, {
        success: true,
        config: (updatedConfig?.config ?? newConfig) as Record<string, any>
      });
    });

    manager.onRequest('slates/config.get_default', async () => {
      getContextBasic();

      let getDefaultConfig = slate.spec.config.handlers.getDefaultConfig;
      if (!getDefaultConfig) {
        return { config: null };
      }

      let context = getEmptyContext();
      let defaultConfig = await traceProviderCall<ConfigType>(
        {
          component: 'config',
          functionName: 'getDefaultConfig',
          message: 'Getting default config',
          successMessage: 'Default config retrieved',
          onSuccess: result => ({
            configKeyCount: getObjectKeyCount(result)
          })
        },
        () => runWithContext(context, async () => getDefaultConfig())
      );
      return withRequestTraces(context, {
        config: (defaultConfig ?? null) as Record<string, any> | null
      });
    });

    manager.onRequest('slates/config.schema.get', async () => {
      getContextBasic();

      let configSchema = slate.spec.config?.discoveryConfigSchema ?? slate.spec.configSchema;
      let inheritance = slate.spec.config?.inheritance;

      return {
        schema: toJsonSchema(configSchema),
        docs: slate.spec.config?.docsReferences ?? [],
        ...(inheritance && inheritance.length > 0 ? { inheritance } : {})
      };
    });

    manager.onRequest('slates/provider.identify', async () => {
      getContextBasic();

      return {
        protocol: SLATES_PROTOCOL_VERSION,
        provider: {
          type: 'provider',
          id: slate.spec.key,
          name: slate.spec.name,
          description: slate.spec.description,
          metadata: slate.spec.parameters.metadata
        },
        docs: slate.spec.docs ?? []
      };
    });

    manager.onRequest('slates/auth.methods.list', async () => {
      getContextBasic();

      return {
        authenticationMethods: slate.spec.auth.authStack.map(m => mapAuthMethod(slate, m))
      };
    });

    manager.onRequest('slates/auth.method.get', async ({ params }) => {
      getContextBasic();
      let authMethod = getAuthMethod(slate, params.authenticationMethodId);

      return {
        authenticationMethod: mapAuthMethod(slate, authMethod)
      };
    });

    manager.onRequest('slates/auth.input.get_default', async ({ params }) => {
      getContextBasic();
      let authMethod = getAuthMethod(slate, params.authenticationMethodId);

      if (!authMethod.getDefaultInput) {
        return { input: null };
      }

      let context = getEmptyContext();
      let input = await traceProviderCall(
        {
          component: 'auth',
          functionName: 'getDefaultInput',
          message: 'Getting default authentication input',
          successMessage: 'Default authentication input retrieved',
          metadata: {
            authenticationMethodId: params.authenticationMethodId,
            authenticationMethodName: authMethod.name
          },
          onSuccess: result => ({
            inputKeyCount: getObjectKeyCount(result)
          })
        },
        () => runWithContext(context, () => authMethod.getDefaultInput!())
      );

      return withRequestTraces(context, { input });
    });

    manager.onRequest('slates/auth.input.changed', async ({ params }) => {
      getContextBasic();
      let authMethod = getAuthMethod(slate, params.authenticationMethodId);
      let newInput = parseAuthMethodInput(
        authMethod,
        params.newInput,
        params.authenticationMethodId
      );

      if (!authMethod.onInputChanged) {
        return { success: true, input: newInput };
      }

      let previousInput: any = null;
      if (params.previousInput !== null) {
        if ('inputSchema' in authMethod && authMethod.inputSchema) {
          let parsedPrev = resolveInputSchema(authMethod.inputSchema).safeParse(
            params.previousInput
          );
          previousInput = parsedPrev.success ? parsedPrev.data : params.previousInput;
        } else {
          previousInput = params.previousInput;
        }
      }

      let context = getEmptyContext();
      let updatedInput = await traceProviderCall(
        {
          component: 'auth',
          functionName: 'onInputChanged',
          message: 'Running authentication input change handler',
          successMessage: 'Authentication input change handler completed',
          metadata: {
            authenticationMethodId: params.authenticationMethodId,
            authenticationMethodName: authMethod.name,
            hasPreviousInput: params.previousInput !== null,
            newInputKeyCount: getObjectKeyCount(newInput)
          },
          onSuccess: result => ({
            returnedInput: !!result?.input
          })
        },
        () =>
          runWithContext(context, () =>
            authMethod.onInputChanged!({
              previousInput,
              newInput
            })
          )
      );

      return withRequestTraces(context, {
        success: true,
        input: updatedInput?.input ?? newInput
      });
    });

    manager.onRequest('slates/auth.output.get', async ({ params }) => {
      getContextBasic();
      let authMethod = getAuthMethod(slate, params.authenticationMethodId);

      let input = parseAuthMethodInput(
        authMethod,
        params.input,
        params.authenticationMethodId
      );

      if ('getOutput' in authMethod) {
        let context = getAuthContext();
        let outputRes = await traceProviderCall(
          {
            component: 'auth',
            functionName: 'getOutput',
            message: 'Getting authentication output',
            successMessage: 'Authentication output retrieved',
            metadata: {
              authenticationMethodId: params.authenticationMethodId,
              authenticationMethodName: authMethod.name,
              inputKeyCount: getObjectKeyCount(input)
            },
            onSuccess: result => ({
              outputKeyCount: getObjectKeyCount(result.output),
              scopeCount: result.scopes?.length ?? 0
            })
          },
          () =>
            runWithContext(context, () =>
              authMethod.getOutput({
                input,
                config: getAuthConfig()
              })
            )
        );
        return withRequestTraces(context, {
          output: outputRes.output,
          scopes: outputRes.scopes
        });
      }

      return { output: input as any };
    });

    manager.onRequest('slates/auth.authorization_callback.handle', async ({ params }) => {
      getContextBasic();
      let authMethod = getAuthMethod(slate, params.authenticationMethodId);

      if ('handleCallback' in authMethod) {
        let input = parseAuthMethodInput(
          authMethod,
          params.input,
          params.authenticationMethodId
        );
        let context = getEmptyContext();
        let callbackRes = await traceProviderCall(
          {
            component: 'auth',
            functionName: 'handleCallback',
            message: 'Handling authentication callback',
            successMessage: 'Authentication callback handled',
            metadata: {
              authenticationMethodId: params.authenticationMethodId,
              authenticationMethodName: authMethod.name,
              scopeCount: params.scopes.length,
              hasCallbackState: !!params.callbackState
            },
            onSuccess: result => ({
              outputKeyCount: getObjectKeyCount(result.output),
              returnedInput: !!result.input,
              returnedScopeCount: result.scopes?.length
            })
          },
          () =>
            runWithContext(context, () =>
              authMethod.handleCallback({
                ...buildCallbackContext(params, input),
                code: params.code
              })
            )
        );

        return withRequestTraces(context, {
          output: callbackRes.output,
          input: callbackRes.input,
          scopes: callbackRes.scopes
        });
      }

      throw new ServiceError(
        preconditionFailedError({
          message: `Authentication method does not support authorization callback handling: ${params.authenticationMethodId}`
        })
      );
    });

    manager.onRequest('slates/auth.authorization_url.get', async ({ params }) => {
      getContextBasic();
      let authMethod = getAuthMethod(slate, params.authenticationMethodId);

      if ('getAuthorizationUrl' in authMethod) {
        let input = parseAuthMethodInput(
          authMethod,
          params.input,
          params.authenticationMethodId
        );
        return getTracedAuthorizationUrl(
          params,
          input,
          authMethod.name,
          {
            functionName: 'getAuthorizationUrl',
            message: 'Getting authentication authorization URL',
            successMessage: 'Authentication authorization URL retrieved'
          },
          ctx => authMethod.getAuthorizationUrl(ctx)
        );
      }

      throw new ServiceError(
        preconditionFailedError({
          message: `Authentication method does not support authorization URL retrieval: ${params.authenticationMethodId}`
        })
      );
    });

    manager.onRequest('slates/auth.admin_authorization_url.get', async ({ params }) => {
      getContextBasic();
      let authMethod = getAuthMethod(slate, params.authenticationMethodId);

      if (authMethod.type === 'auth.oauth' && authMethod.adminSetup) {
        let { adminSetup } = authMethod;
        let input = parseAuthMethodInput(
          authMethod,
          params.input,
          params.authenticationMethodId
        );
        return getTracedAuthorizationUrl(
          params,
          input,
          authMethod.name,
          {
            functionName: 'adminSetup.getAuthorizationUrl',
            message: 'Getting admin setup authorization URL',
            successMessage: 'Admin setup authorization URL retrieved',
            metadata: { usesDefault: !adminSetup.getAuthorizationUrl }
          },
          ctx =>
            adminSetup.getAuthorizationUrl
              ? adminSetup.getAuthorizationUrl(ctx)
              : authMethod.getAuthorizationUrl(ctx)
        );
      }

      throw new ServiceError(
        preconditionFailedError({
          message: `Authentication method does not support admin setup: ${params.authenticationMethodId}`
        })
      );
    });

    manager.onRequest('slates/auth.admin_callback.handle', async ({ params }) => {
      getContextBasic();
      let authMethod = getAuthMethod(slate, params.authenticationMethodId);

      if (authMethod.type === 'auth.oauth' && authMethod.adminSetup) {
        let { adminSetup } = authMethod;
        let input = parseAuthMethodInput(
          authMethod,
          params.input,
          params.authenticationMethodId
        );
        let ctx = { ...buildCallbackContext(params, input), code: params.code };

        let handleCallback = async (): Promise<{ instructions?: string }> => {
          if (adminSetup.handleCallback) return adminSetup.handleCallback(ctx);

          let code = ctx.code;
          if (!code) {
            throw new ServiceError(
              badRequestError({
                message: `Admin setup callback did not include an authorization code: ${params.authenticationMethodId}`
              })
            );
          }

          await authMethod.handleCallback({ ...ctx, code });
          return {};
        };

        let context = getEmptyContext();
        let callbackRes = await traceProviderCall(
          {
            component: 'auth',
            functionName: 'adminSetup.handleCallback',
            message: 'Handling admin setup callback',
            successMessage: 'Admin setup callback handled',
            metadata: {
              authenticationMethodId: params.authenticationMethodId,
              authenticationMethodName: authMethod.name,
              scopeCount: params.scopes.length,
              hasCode: !!params.code,
              hasCallbackState: !!params.callbackState,
              usesDefault: !adminSetup.handleCallback
            },
            onSuccess: result => ({
              returnedInstructions: !!result.instructions
            })
          },
          () => runWithContext(context, handleCallback)
        );

        return withRequestTraces(context, {
          instructions: callbackRes.instructions
        });
      }

      throw new ServiceError(
        preconditionFailedError({
          message: `Authentication method does not support admin setup: ${params.authenticationMethodId}`
        })
      );
    });

    manager.onRequest('slates/auth.profile.get', async ({ params }) => {
      getContextBasic();
      let authMethod = getAuthMethod(slate, params.authenticationMethodId);

      if (authMethod.getProfile) {
        let input = parseAuthMethodInput(
          authMethod,
          params.input,
          params.authenticationMethodId
        );
        let context = getAuthContext();
        let profileRes = await traceProviderCall(
          {
            component: 'auth',
            functionName: 'getProfile',
            message: 'Getting authentication profile',
            successMessage: 'Authentication profile retrieved',
            metadata: {
              authenticationMethodId: params.authenticationMethodId,
              authenticationMethodName: authMethod.name,
              scopeCount: params.scopes.length,
              inputKeyCount: getObjectKeyCount(input),
              outputKeyCount: getObjectKeyCount(params.output)
            },
            onSuccess: result => ({
              profileKeyCount: getObjectKeyCount(result.profile)
            })
          },
          () =>
            runWithContext(context, () => {
              if (authMethod.type === 'auth.oauth') {
                return authMethod.getProfile!({
                  output: params.output as any,
                  input,
                  scopes: params.scopes,
                  config: getAuthConfig()
                });
              }

              return authMethod.getProfile!({
                output: params.output as any,
                input,
                scopes: params.scopes,
                config: getAuthConfig()
              })!;
            })
        );

        return withRequestTraces(context, {
          profile: profileRes.profile
        });
      }

      throw new ServiceError(
        preconditionFailedError({
          message: `Authentication method does not support profile retrieval: ${params.authenticationMethodId}`
        })
      );
    });

    manager.onRequest('slates/auth.token_refresh.handle', async ({ params }) => {
      getContextBasic();
      let authMethod = getAuthMethod(slate, params.authenticationMethodId);

      if ('handleTokenRefresh' in authMethod && authMethod.handleTokenRefresh) {
        let input = parseAuthMethodInput(
          authMethod,
          params.input,
          params.authenticationMethodId
        );
        let context = getAuthContext();
        let refreshRes = await traceProviderCall(
          {
            component: 'auth',
            functionName: 'handleTokenRefresh',
            message: 'Refreshing authentication token',
            successMessage: 'Authentication token refreshed',
            metadata: {
              authenticationMethodId: params.authenticationMethodId,
              authenticationMethodName: authMethod.name,
              scopeCount: params.scopes.length,
              inputKeyCount: getObjectKeyCount(input),
              outputKeyCount: getObjectKeyCount(params.output)
            },
            onSuccess: result => ({
              refreshedOutputKeyCount: getObjectKeyCount(result.output),
              returnedInput: !!result.input
            })
          },
          () =>
            runWithContext(context, () => {
              if (authMethod.type === 'auth.oauth') {
                return authMethod.handleTokenRefresh!({
                  output: params.output as any,
                  input,
                  clientId: params.clientId,
                  clientSecret: params.clientSecret,
                  scopes: params.scopes,
                  config: getAuthConfig()
                });
              }

              return authMethod.handleTokenRefresh!({
                output: params.output as any,
                input,
                clientId: params.clientId,
                clientSecret: params.clientSecret,
                scopes: params.scopes,
                config: getAuthConfig()
              });
            })
        );

        return withRequestTraces(context, {
          output: refreshRes.output,
          input: refreshRes.input
        });
      }

      throw new ServiceError(
        preconditionFailedError({
          message: `Authentication method does not support token refresh handling: ${params.authenticationMethodId}`
        })
      );
    });

    manager.onRequest('slates/actions.list', async ({ params }) => {
      getContextBasic();

      let actions = getExposedActions(
        slate,
        !!params.includeAdapterActions && supportsAdapters()
      );

      if (!supportsTriggerGroups()) {
        actions = actions.filter(action => action.type !== 'trigger');
      }

      return {
        actions: actions.map(a => mapAction(slate, a))
      };
    });

    manager.onRequest('slates/adapters.list', async () => {
      getContextBasic();

      return {
        adapters: supportsAdapters() ? (slate.adapters ?? []).map(mapAdapter) : []
      };
    });

    manager.onRequest('slates/adapter.get', async ({ params }) => {
      getContextBasic();
      if (!supportsAdapters()) {
        throw new ServiceError(notFoundError(`adapter`, params.adapterId));
      }
      let adapter = getAdapter(slate, params.adapterId);

      return {
        adapter: mapAdapter(adapter)
      };
    });

    manager.onRequest('slates/action.get', async ({ params }) => {
      getContextBasic();
      let action = getExposedAction(slate, params.actionId, supportsAdapters());

      return {
        action: mapAction(slate, action)
      };
    });

    manager.onRequest('slates/trigger_groups.list', async () => {
      getContextBasic();

      return {
        triggerGroups: getExposedTriggerGroups(slate, supportsAdapters()).map(mapTriggerGroup)
      };
    });

    manager.onRequest('slates/tool_categories.list', async () => {
      getContextBasic();

      return {
        toolCategories: getExposedToolCategories(slate, supportsAdapters()).map(
          mapToolCategory
        )
      };
    });

    manager.onRequest('slates/health.check', async () => {
      let check = slate.health?.check;
      if (!check) {
        throw new ServiceError(
          preconditionFailedError({ message: 'Provider does not implement a health check' })
        );
      }

      let ctx = getContextFull();
      let context = createContext(ctx.config, {}, ctx.auth?.output!);
      let result = await traceProviderCall(
        {
          component: 'health',
          functionName: 'check',
          message: 'Running health check',
          successMessage: result => `Health check reported ${result.status}`
        },
        async () => normalizeHealthResult(await runWithContext(context, () => check(context)))
      );

      return withRequestTraces(context, result);
    });

    manager.onRequest('slates/health.public_check', async () => {
      let publicCheck = slate.health?.publicCheck;
      if (!publicCheck) {
        throw new ServiceError(
          preconditionFailedError({
            message: 'Provider does not implement a public health check'
          })
        );
      }

      getContextBasic();
      let context = new SlatePublicContext({}, slate.spec, logger, null, runtimeInfo.get());
      let result = await traceProviderCall(
        {
          component: 'health',
          functionName: 'publicCheck',
          message: 'Running public health check',
          successMessage: result => `Public health check reported ${result.status}`
        },
        async () =>
          normalizeHealthResult(await runWithContext(context, () => publicCheck(context)))
      );

      return withRequestTraces(context, result);
    });

    manager.onRequest('slates/trigger_group.get', async ({ params }) => {
      getContextBasic();
      let triggerGroup = getTriggerGroup(slate, params.triggerGroupId);

      return {
        triggerGroup: mapTriggerGroup(triggerGroup)
      };
    });

    manager.onRequest('slates/action.tool.invoke', async ({ params }) => {
      let action = getActionWithType(slate, 'tool', params.actionId);

      let input = validate(
        action.inputSchema,
        params.input,
        'input',
        `Invalid input for tool ID: ${params.actionId}`
      );

      let invoke = async (context: SlatePublicContext<any>) => {
        let res = await traceProviderCall(
          {
            component: 'action',
            functionName: 'handleInvocation',
            message: `Starting tool ${formatEntityLabel(action.name, action.key)}`,
            successMessage: `Completed tool ${formatEntityLabel(action.name, action.key)}`,
            errorMessage: `Tool ${formatEntityLabel(action.name, action.key)} failed`,
            metadata: {
              actionId: action.key,
              actionName: action.name,
              actionType: action.type,
              isPublic: action.isPublic,
              inputKeyCount: getObjectKeyCount(input)
            },
            onSuccess: result => ({
              hasMessage: !!result.message,
              actionResultMessage: result.message,
              outputKeyCount: getObjectKeyCount(result.output),
              attachmentCount: result.attachments?.length
            })
          },
          () => runWithContext(context, () => action.handleInvocation(context as any))
        );

        let contextAttachments = await context._finalizeAttachments();
        let merged = mergeAttachments(
          [...(res.attachments ?? []), ...contextAttachments],
          res.output
        );

        let redacted = redactUrlAttachmentSecrets(
          merged,
          context._getAuthConfigForRedaction()
        );
        let finalAttachments = await routeAttachmentsThroughDirectUpload(
          redacted,
          getLiveInvocation()
        );

        return withRequestTraces(context, {
          output: res.output,
          message: res.message,
          attachments: finalAttachments
        });
      };

      if (action.isPublic) {
        getContextBasic();
        return invoke(
          new SlatePublicContext(
            input,
            slate.spec,
            logger,
            getLiveInvocation(),
            runtimeInfo.get()
          )
        );
      }

      let ctx = getContextFull();
      return invoke(createContext(ctx.config, input, ctx.auth?.output!, getLiveInvocation()));
    });

    manager.onRequest('slates/action.trigger.map_event', async ({ params }) => {
      let ctx = getContextFull();
      let action = getActionWithType(slate, 'trigger', params.actionId);

      let input = validate(
        action.inputSchema,
        params.input,
        'input',
        `Invalid event for trigger ID: ${params.actionId}`
      );

      let context = createContext(ctx.config, input, ctx.auth?.output!);
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'handleEvent',
          message: `Mapping event for trigger ${formatEntityLabel(action.name, action.key)}`,
          successMessage: result =>
            `Mapped trigger event "${result.type}" for ${formatEntityLabel(action.name, action.key)}`,
          errorMessage: `Trigger ${formatEntityLabel(action.name, action.key)} failed while mapping an event`,
          metadata: {
            actionId: action.key,
            actionName: action.name,
            actionType: action.type,
            inputKeyCount: getObjectKeyCount(input)
          },
          onSuccess: result => ({
            eventType: result.type,
            hasEventId: !!result.id,
            outputKeyCount: getObjectKeyCount(result.output)
          })
        },
        () => runWithContext(context, () => action.map(context))
      );

      let attributes = extractEventAttributes(action.eventAttributes ?? [], res.output);

      return withRequestTraces(context, {
        id: res.id,
        type: res.type,
        output: res.output,
        ...(Object.keys(attributes).length ? { attributes } : {})
      });
    });

    manager.onRequest('slates/action.trigger.poll_events', async ({ params }) => {
      getContextBasic();

      if (supportsTriggerGroups()) {
        throw new ServiceError(
          badRequestError({
            message: `Legacy trigger polling is disabled once trigger_group support is announced: ${params.actionId}`
          })
        );
      }

      return { inputs: [], updatedState: params.state };
    });

    manager.onRequest('slates/action.trigger.webhook_handle', async ({ params }) => {
      getContextBasic();

      if (supportsTriggerGroups()) {
        throw new ServiceError(
          badRequestError({
            message: `Legacy trigger webhook handling is disabled once trigger_group support is announced: ${params.actionId}`
          })
        );
      }

      return { inputs: [], updatedState: params.state, response: null };
    });

    manager.onRequest('slates/action.trigger.webhook_register', async ({ params }) => {
      getContextBasic();

      if (supportsTriggerGroups()) {
        throw new ServiceError(
          badRequestError({
            message: `Legacy trigger webhook registration is disabled once trigger_group support is announced: ${params.actionId}`
          })
        );
      }

      return { registrationDetails: null };
    });

    manager.onRequest('slates/action.trigger.webhook_unregister', async ({ params }) => {
      getContextBasic();

      if (supportsTriggerGroups()) {
        throw new ServiceError(
          badRequestError({
            message: `Legacy trigger webhook unregistration is disabled once trigger_group support is announced: ${params.actionId}`
          })
        );
      }

      return {};
    });

    manager.onRequest('slates/trigger_group.webhook.targets_list', async ({ params }) => {
      let ctx = getContextFull();
      let group = getTriggerGroup(slate, params.triggerGroupId);
      let autoRegistration = getWebhookAutoRegistration(group);

      const input: Parameters<typeof autoRegistration.webhookTargetList>[0]['input'] = {
        pageToken: params.pageToken ?? null,
        selection: validateTriggerGroupSelection(group, params.selection)
      };
      let context = createContext(ctx.config, input, ctx.auth?.output!);
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'webhookTargetList',
          message: `Listing webhook targets for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: result =>
            `Listed ${result.targets.length} webhook target(s) for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while listing webhook targets`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name
          },
          onSuccess: result => ({
            targetCount: result.targets.length,
            hasNextPageToken: result.nextPageToken !== null
          })
        },
        () => runWithContext(context, () => autoRegistration.webhookTargetList(context))
      );

      return withRequestTraces(context, {
        targets: res.targets,
        nextPageToken: res.nextPageToken ?? null,
        isPartial: res.isPartial ?? false
      });
    });

    manager.onRequest('slates/trigger_group.webhook.register', async ({ params }) => {
      let ctx = getContextFull();
      let group = getTriggerGroup(slate, params.triggerGroupId);
      let autoRegistration = getWebhookAutoRegistration(group);

      const input: Parameters<typeof autoRegistration.webhookRegister>[0]['input'] = {
        webhookTargetIdentifier: params.webhookTargetIdentifier,
        webhookTargetPayload: params.webhookTargetPayload,
        webhookUrl: params.webhookUrl,
        operationId: params.operationId,
        selection: validateTriggerGroupSelection(group, params.selection),
        deliveryConfig: params.deliveryConfig
      };
      let context = createContext(ctx.config, input, ctx.auth?.output!);
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'webhookRegister',
          message: `Registering webhook for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: `Registered webhook for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while registering a webhook`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name,
            webhookTargetIdentifier: params.webhookTargetIdentifier
          }
        },
        () =>
          runWithContext(context, async () =>
            validateWebhookRegistration(await autoRegistration.webhookRegister(context))
          )
      );

      return withRequestTraces(context, res);
    });

    manager.onRequest('slates/trigger_group.webhook.renew', async ({ params }) => {
      let ctx = getContextFull();
      let group = getTriggerGroup(slate, params.triggerGroupId);
      let autoRegistration = getWebhookAutoRegistration(group);
      let renew = autoRegistration.webhookRenew;
      if (!renew) {
        throw new ServiceError(
          badRequestError({
            message: `Trigger group does not support webhook renewal: ${params.triggerGroupId}`
          })
        );
      }

      const input: Parameters<typeof renew>[0]['input'] = {
        webhookRegistrationIdentifier: params.webhookRegistrationIdentifier,
        webhookRegistrationPayload: params.webhookRegistrationPayload,
        webhookUrl: params.webhookUrl,
        webhookTargetIdentifier: params.webhookTargetIdentifier,
        webhookTargetPayload: params.webhookTargetPayload,
        operationId: params.operationId,
        selection: validateTriggerGroupSelection(group, params.selection),
        deliveryConfig: params.deliveryConfig
      };
      let context = createContext(ctx.config, input, ctx.auth?.output!);
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'webhookRenew',
          message: `Renewing webhook for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: `Renewed webhook for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while renewing a webhook`,
          metadata: { triggerGroupId: group.key, triggerGroupName: group.name }
        },
        () =>
          runWithContext(context, async () =>
            validateWebhookRegistration(await renew(context))
          )
      );

      return withRequestTraces(context, res);
    });

    manager.onRequest('slates/trigger_group.webhook.unregister', async ({ params }) => {
      let ctx = getContextFull();
      let group = getTriggerGroup(slate, params.triggerGroupId);
      let autoRegistration = getWebhookAutoRegistration(group);

      let context = createContext(
        ctx.config,
        {
          webhookRegistrationIdentifier: params.webhookRegistrationIdentifier,
          webhookRegistrationPayload: params.webhookRegistrationPayload
        },
        ctx.auth?.output!
      );
      await traceProviderCall(
        {
          component: 'action',
          functionName: 'webhookUnregister',
          message: `Unregistering webhook for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: `Unregistered webhook for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while unregistering a webhook`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name,
            webhookRegistrationIdentifier: params.webhookRegistrationIdentifier
          }
        },
        () => runWithContext(context, () => autoRegistration.webhookUnregister(context))
      );

      return withRequestTraces(context, {});
    });

    manager.onRequest('slates/trigger_group.webhook.manual_setup', async ({ params }) => {
      getContextBasic();
      let group = getTriggerGroup(slate, params.triggerGroupId);
      let manualRegistration = getWebhookManualRegistration(group);

      let context = createContext({}, { webhookUrl: params.webhookUrl }, {});
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'webhookManualSetup',
          message: `Building manual webhook setup for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: `Built manual webhook setup for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while building a manual webhook setup`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name
          }
        },
        () => runWithContext(context, () => manualRegistration.setup(context))
      );

      return {
        webhookSetupDocument: res.webhookSetupDocument,
        partialWebhookRegistrationPayload: res.partialWebhookRegistrationPayload
      };
    });

    manager.onRequest('slates/trigger_group.webhook.manual_finish', async ({ params }) => {
      getContextBasic();
      let group = getTriggerGroup(slate, params.triggerGroupId);
      let manualRegistration = getWebhookManualRegistration(group);

      if (!manualRegistration.finish) {
        throw new ServiceError(
          badRequestError({
            message: `Trigger group does not support manual webhook finish: ${params.triggerGroupId}`
          })
        );
      }

      let context = createContext(
        {},
        {
          webhookUrl: params.webhookUrl,
          partialWebhookRegistrationPayload: params.partialWebhookRegistrationPayload,
          userWebhookRegistrationPayload: params.userWebhookRegistrationPayload
        },
        {}
      );
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'webhookManualFinish',
          message: `Finishing manual webhook setup for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: `Finished manual webhook setup for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while finishing a manual webhook setup`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name
          }
        },
        () => runWithContext(context, () => manualRegistration.finish!(context))
      );

      return withRequestTraces(context, {
        webhookRegistrationPayload: res.webhookRegistrationPayload
      });
    });

    manager.onRequest('slates/trigger_group.webhook.process', async ({ params }) => {
      let group = getTriggerGroup(slate, params.triggerGroupId);
      if (group.source !== 'webhook' || !group.webhook) {
        throw new ServiceError(
          badRequestError({
            message: `Trigger group does not support webhook processing: ${params.triggerGroupId}`
          })
        );
      }

      let context = createContext(
        {},
        {
          request: toWebhookRequest(params),
          webhookRegistrationPayload: params.webhookRegistrationPayload
        },
        {}
      );
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'webhookProcess',
          message: `Processing webhook request for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: result =>
            `Extracted ${result.events.length} event(s) from webhook request for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while processing a webhook request`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name,
            requestMethod: params.method,
            hasRequestBody: !!params.body
          },
          onSuccess: result => ({
            eventCount: result.events.length,
            hasResponse: result.response !== undefined,
            skipped: !!result.skipped
          })
        },
        () => runWithContext(context, () => group.webhook!.process(context))
      );

      for (let event of res.events) {
        if (!event.matchers) {
          throw new ServiceError(
            preconditionFailedError({
              message: `Trigger group "${group.key}" process handler must return matchers for every event (return [] if there is nothing to assert)`
            })
          );
        }
      }

      let response =
        res.response === undefined
          ? undefined
          : await serializeWebhookHttpResponse(res.response);

      return withRequestTraces(context, {
        events: res.events.map(event => ({
          matchers: event.matchers,
          payload: event.payload,
          idempotencyKey: event.idempotencyKey,
          triggerIds: group.webhook?.expandWebhook
            ? []
            : evaluateTriggerMatches(slate, group.key, event.payload)
        })),
        ...(group.webhook?.expandWebhook ? { requiresExpansion: true } : {}),
        response,
        skipped: res.skipped ?? null
      });
    });

    manager.onRequest(
      'slates/trigger_group.webhook.delivery_authenticate',
      async ({ params }) => {
        let group = getTriggerGroup(slate, params.triggerGroupId);
        let deliveryConfig = getWebhookDeliveryConfig(group);

        let context = createContext(
          {},
          {
            request: toWebhookRequest(params),
            deliveryConfig: params.deliveryConfig
          },
          {}
        );
        let res = await traceProviderCall(
          {
            component: 'action',
            functionName: 'webhookDeliveryAuthenticate',
            message: `Authenticating a delivery for trigger group ${formatEntityLabel(group.name, group.key)}`,
            successMessage: result =>
              result.rejected
                ? `Rejected a delivery with status ${result.rejected.status} for trigger group ${formatEntityLabel(group.name, group.key)}`
                : `Authenticated a delivery for ${result.routingKeys.length} routing key(s) for trigger group ${formatEntityLabel(group.name, group.key)}`,
            errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while authenticating a delivery`,
            metadata: {
              triggerGroupId: group.key,
              triggerGroupName: group.name,
              requestMethod: params.method,
              hasRequestBody: !!params.body
            },
            onSuccess: result => ({
              routingKeyCount: result.routingKeys.length,
              rejectedStatus: result.rejected?.status ?? null
            })
          },
          () =>
            runWithContext(context, async () => {
              let authentication = await deliveryConfig.authenticate(context);
              return validate(
                slatesTriggerGroupWebhookDeliveryAuthentication,
                authentication.rejected
                  ? { routingKeys: [], rejected: authentication.rejected }
                  : { routingKeys: authentication.routingKeys, rejected: null },
                'trigger_group.webhook.delivery_authentication',
                'Webhook delivery authentication returned an invalid result'
              );
            })
        );

        return withRequestTraces(context, res);
      }
    );

    manager.onRequest('slates/trigger_group.webhook.expand', async ({ params }) => {
      let ctx = getContextFull();
      let group = getTriggerGroup(slate, params.triggerGroupId);
      let expand = group.source === 'webhook' ? group.webhook?.expandWebhook : undefined;
      if (!expand) {
        throw new ServiceError(
          badRequestError({
            message: `Trigger group does not support webhook expansion: ${params.triggerGroupId}`
          })
        );
      }

      const input: Parameters<typeof expand>[0]['input'] = {
        payload: params.payload,
        state: params.state ?? null,
        selection: validateTriggerGroupSelection(group, params.selection),
        deliveryId: params.deliveryId,
        webhookRegistrationPayload: params.webhookRegistrationPayload
      };
      let context = createContext(ctx.config, input, ctx.auth?.output!);
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'expandWebhook',
          message: `Expanding webhook delivery for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: `Expanded webhook delivery for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while expanding a webhook delivery`,
          metadata: { triggerGroupId: group.key, triggerGroupName: group.name }
        },
        () =>
          runWithContext(context, async () =>
            validate(
              slatesTriggerGroupWebhookExpansionResult,
              await expand(context),
              'trigger_group.webhook.expansion',
              'Webhook expansion returned an invalid result'
            )
          )
      );

      return withRequestTraces(context, {
        ...(res.updatedState !== undefined ? { updatedState: res.updatedState } : {}),
        events: res.events.map(event => ({
          ...event,
          triggerIds: evaluateTriggerMatches(slate, group.key, event.payload)
        }))
      });
    });

    manager.onRequest('slates/trigger_group.routing_matchers.get', async ({ params }) => {
      let ctx = getContextFull();
      let group = getTriggerGroup(slate, params.triggerGroupId);

      let context = createContext(ctx.config, {}, ctx.auth?.output!);
      let matchers = await traceProviderCall(
        {
          component: 'action',
          functionName: 'routingMatchers',
          message: `Getting routing matchers for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: result =>
            `Retrieved ${result.length} routing matcher(s) for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while getting routing matchers`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name
          },
          onSuccess: result => ({
            matcherCount: result.length
          })
        },
        () => runWithContext(context, () => group.routingMatchers(context))
      );

      return withRequestTraces(context, { matchers });
    });

    manager.onRequest('slates/trigger_group.selection.options_list', async ({ params }) => {
      let ctx = getContextFull();
      let group = getTriggerGroup(slate, params.triggerGroupId);
      let handler = Object.hasOwn(group.selectionOptions ?? {}, params.field)
        ? group.selectionOptions?.[params.field]?.list
        : undefined;
      if (!handler) {
        throw new ServiceError(
          badRequestError({
            message: `Trigger group ${params.triggerGroupId} has no options for selection field: ${params.field}`
          })
        );
      }

      let context = createContext(
        ctx.config,
        {
          query: params.query?.trim() || null,
          pageToken: params.pageToken ?? null,
          selection: params.selection ?? {}
        },
        ctx.auth?.output!
      );
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'selectionOptions',
          message: `Listing ${params.field} options for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: result =>
            `Listed ${result.options.length} ${params.field} option(s) for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while listing ${params.field} options`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name,
            field: params.field
          },
          onSuccess: result => ({
            optionCount: result.options.length
          })
        },
        () => runWithContext(context, () => handler(context))
      );

      return withRequestTraces(context, {
        options: res.options,
        nextPageToken: res.nextPageToken ?? null
      });
    });

    manager.onRequest('slates/option_list.options_list', async ({ params }) => {
      let ctx = getContextFull();
      let list = getOptionList(slate, params.optionListId);
      let listParams = validate(
        list.paramsSchema,
        params.params ?? {},
        'option_list.params',
        `Invalid params for option list "${list.key}"`
      );

      let context = createContext(
        ctx.config,
        {
          query: params.query?.trim() || null,
          pageToken: params.pageToken ?? null,
          params: listParams
        },
        ctx.auth?.output!
      );
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'optionList',
          message: `Listing options of option list "${list.key}"`,
          successMessage: result =>
            `Listed ${result.options.length} option(s) of option list "${list.key}"`,
          errorMessage: `Option list "${list.key}" failed`,
          metadata: {
            optionListId: list.key
          },
          onSuccess: result => ({
            optionCount: result.options.length
          })
        },
        () => runWithContext(context, () => list.list(context))
      );

      return withRequestTraces(context, {
        options: res.options,
        nextPageToken: res.nextPageToken ?? null
      });
    });

    manager.onRequest('slates/trigger_group.polling.poll', async ({ params }) => {
      let ctx = getContextFull();
      let group = getTriggerGroup(slate, params.triggerGroupId);
      if (group.source !== 'polling' || !group.polling) {
        throw new ServiceError(
          badRequestError({
            message: `Trigger group does not support polling: ${params.triggerGroupId}`
          })
        );
      }

      const input: Parameters<NonNullable<typeof group.polling>['pollEvents']>[0]['input'] = {
        state: params.state,
        selection: validateTriggerGroupSelection(group, params.selection)
      };
      let context = createContext(ctx.config, input, ctx.auth?.output!);
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'pollEvents',
          message: `Polling events for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: result =>
            `Polled ${result.events.length} event(s) for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while polling events`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name,
            hasPreviousState: params.state !== null
          },
          onSuccess: result => ({
            eventCount: result.events.length,
            hasUpdatedState: result.updatedState !== undefined
          })
        },
        () => runWithContext(context, () => group.polling!.pollEvents(context))
      );

      return withRequestTraces(context, {
        updatedState: res.updatedState,
        events: res.events.map(event => ({
          payload: event.payload,
          idempotencyKey: event.idempotencyKey,
          triggerIds: evaluateTriggerMatches(slate, group.key, event.payload)
        }))
      });
    });

    let getGatewayTriggerGroup = (triggerGroupId: string) => {
      let group = getTriggerGroup(slate, triggerGroupId);
      if (group.source !== 'gateway' || !group.gateway) {
        throw new ServiceError(
          badRequestError({
            message: `Trigger group does not support gateway connections: ${triggerGroupId}`
          })
        );
      }
      return { group, gateway: group.gateway };
    };

    manager.onRequest('slates/trigger_group.gateway.connect', async ({ params }) => {
      let ctx = getContextFull();
      let { group, gateway } = getGatewayTriggerGroup(params.triggerGroupId);

      let context = createContext(ctx.config, { state: params.state }, ctx.auth?.output!);
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'gatewayConnect',
          message: `Preparing gateway connection for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: () =>
            `Prepared gateway connection for trigger group ${formatEntityLabel(group.name, group.key)}`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while preparing a gateway connection`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name,
            hasPreviousState: params.state !== null
          }
        },
        () => runWithContext(context, () => gateway.connect(context))
      );

      return withRequestTraces(context, { url: res.url, state: res.state });
    });

    manager.onRequest('slates/trigger_group.gateway.receive', async ({ params }) => {
      let ctx = getContextFull();
      let { group, gateway } = getGatewayTriggerGroup(params.triggerGroupId);

      const input: Parameters<typeof gateway.receive>[0]['input'] = {
        state: params.state,
        frames: params.frames,
        closed: params.closed ?? null
      };
      let context = createContext(ctx.config, input, ctx.auth?.output!);
      let res = await traceProviderCall(
        {
          component: 'action',
          functionName: 'gatewayReceive',
          message: `Handling ${params.frames.length} gateway frame(s) for trigger group ${formatEntityLabel(group.name, group.key)}`,
          successMessage: result =>
            `Handled gateway frames for trigger group ${formatEntityLabel(group.name, group.key)} (${result.events?.length ?? 0} event(s))`,
          errorMessage: `Trigger group ${formatEntityLabel(group.name, group.key)} failed while handling gateway frames`,
          metadata: {
            triggerGroupId: group.key,
            triggerGroupName: group.name,
            frameCount: params.frames.length,
            closed: params.closed ?? null
          },
          onSuccess: result => ({
            eventCount: result.events?.length ?? 0,
            sendCount: result.send?.length ?? 0,
            close: result.close ?? null
          })
        },
        () => runWithContext(context, () => gateway.receive(context))
      );

      return withRequestTraces(context, {
        state: res.state,
        // Outbound frames (e.g. IDENTIFY) embed credentials; the hub restores them at the socket.
        send: new AuthConfigSecretRedactor(
          context._getAuthConfigForRedaction()
        ).redactEmbedded(res.send ?? []),
        heartbeat: res.heartbeat ?? null,
        heartbeatAcked: res.heartbeatAcked,
        close: res.close ?? null,
        events: (res.events ?? []).map(event => ({
          payload: event.payload,
          idempotencyKey: event.idempotencyKey,
          triggerIds: evaluateTriggerMatches(slate, group.key, event.payload)
        }))
      });
    });
  });
