import type { SlatesInputInheritanceRule } from '@slates/proto';
import type { SlateAuthDocsReference } from '../docs';
import type { VersionedSchemaInput } from '../schema';

type SlateAuthCallbackConfig = Record<string, any>;

type SlateOauthAuthorizationUrlContext<InputType> = {
  redirectUri: string;
  state: string;
  input: InputType;
  clientId: string;
  clientSecret: string;
  scopes: string[];
  config?: SlateAuthCallbackConfig;
};

type SlateOauthAuthorizationUrlResult<InputType> = {
  url: string;
  input?: InputType;
  callbackState?: Record<string, any>;
};

type SlateOauthCallbackContext<InputType> = {
  code: string;
  state: string;
  redirectUri: string;
  input: InputType;
  clientId: string;
  clientSecret: string;
  scopes: string[];
  callbackParams?: Record<string, string>;
  callbackState: Record<string, any>;
  config?: SlateAuthCallbackConfig;
};

type SlateOauthAdminCallbackContext<InputType> = Omit<
  SlateOauthCallbackContext<InputType>,
  'code'
> & {
  code?: string;
};

export type SlateAuthWithOauth<
  InputType extends {},
  OutputType extends {
    token: string;
    refreshToken?: string;
    expiresAt?: number | string | Date;
  }
> = {
  type: 'auth.oauth';

  name: string;
  key: string;

  scopes: {
    title: string;
    description?: string;
    scope: string;
  }[];

  adapters?: string[];

  // Set when the provider issues the same rotating token pair to every
  // connection of one installation, so a refresh must update all of them.
  syncTokensAcrossConnections?: boolean;

  // Missing hooks fall back to the regular flow (callback output discarded).
  // Returned instructions are markdown shown to the admin. `required` means users
  // can't connect until an admin has completed setup; otherwise it is optional.
  adminSetup?: {
    required?: boolean;

    getAuthorizationUrl?: (
      ctx: SlateOauthAuthorizationUrlContext<InputType>
    ) => Promise<SlateOauthAuthorizationUrlResult<InputType>>;

    handleCallback?: (
      ctx: SlateOauthAdminCallbackContext<InputType>
    ) => Promise<{ instructions?: string }>;
  };

  docs?: SlateAuthDocsReference[];

  inputSchema?: VersionedSchemaInput<InputType>;
  credentialsSchema?: VersionedSchemaInput<any>;
  inputInheritance?: SlatesInputInheritanceRule[];

  onInputChanged?: (params: {
    previousInput: InputType | null;
    newInput: InputType;
  }) => Promise<{ input?: InputType } | undefined>;

  getDefaultInput?: () => Promise<InputType>;

  getAuthorizationUrl: (
    ctx: SlateOauthAuthorizationUrlContext<InputType>
  ) => Promise<SlateOauthAuthorizationUrlResult<InputType>>;

  handleCallback: (ctx: SlateOauthCallbackContext<InputType>) => Promise<{
    output: OutputType;
    input?: InputType;
    scopes?: string[];
  }>;

  handleTokenRefresh?: (ctx: {
    output: OutputType;
    input: InputType;
    clientId: string;
    clientSecret: string;
    scopes: string[];
    config?: SlateAuthCallbackConfig;
  }) => Promise<{
    output: OutputType;
    input?: InputType;
  }>;

  getProfile?: (ctx: {
    output: OutputType;
    input: InputType;
    scopes: string[];
    config?: SlateAuthCallbackConfig;
  }) => Promise<{
    profile: Record<string, any>;
  }>;
};

export type SlateAuthWithToken<InputType extends {}, OutputType extends { token?: string }> = {
  type: 'auth.token';

  name: string;
  key: string;

  adapters?: string[];

  inputSchema?: VersionedSchemaInput<InputType>;
  credentialsSchema?: VersionedSchemaInput<any>;
  inputInheritance?: SlatesInputInheritanceRule[];

  docs?: SlateAuthDocsReference[];

  getOutput: (ctx: { input: InputType; config?: SlateAuthCallbackConfig }) => Promise<{
    output: OutputType;
    scopes?: string[];
  }>;

  onInputChanged?: (params: {
    previousInput: InputType;
    newInput: InputType;
  }) => Promise<{ input?: InputType } | undefined>;

  getDefaultInput?: () => Promise<InputType>;

  getProfile?: (ctx: {
    output: OutputType;
    input: InputType;
    scopes: string[];
    config?: SlateAuthCallbackConfig;
  }) => Promise<{
    profile: Record<string, any>;
  }>;
};

export type SlateAuthWithServiceAccount<InputType extends {}, OutputType extends {}> = {
  type: 'auth.service_account';

  name: string;
  key: string;

  adapters?: string[];

  inputSchema?: VersionedSchemaInput<InputType>;
  credentialsSchema?: VersionedSchemaInput<any>;
  inputInheritance?: SlatesInputInheritanceRule[];

  docs?: SlateAuthDocsReference[];

  getOutput: (ctx: { input: InputType; config?: SlateAuthCallbackConfig }) => Promise<{
    output: OutputType;
    scopes?: string[];
  }>;

  onInputChanged?: (params: {
    previousInput: InputType;
    newInput: InputType;
  }) => Promise<{ input?: InputType } | undefined>;

  getDefaultInput?: () => Promise<InputType>;

  getProfile?: (ctx: {
    output: OutputType;
    input: InputType;
    scopes: string[];
    config?: SlateAuthCallbackConfig;
  }) => Promise<{
    profile: Record<string, any>;
  }>;
};

export type SlateAuthWithCustomData<InputType extends {}, OutputType extends {}> = {
  type: 'auth.custom';

  name: string;
  key: string;

  adapters?: string[];

  inputSchema?: VersionedSchemaInput<InputType>;
  credentialsSchema?: VersionedSchemaInput<any>;
  inputInheritance?: SlatesInputInheritanceRule[];

  docs?: SlateAuthDocsReference[];

  getOutput: (ctx: { input: InputType; config?: SlateAuthCallbackConfig }) => Promise<{
    output: OutputType;
    scopes?: string[];
  }>;

  handleTokenRefresh?: (ctx: {
    output: OutputType;
    input: InputType;
    clientId: string;
    clientSecret: string;
    scopes: string[];
    config?: SlateAuthCallbackConfig;
  }) => Promise<{
    output: OutputType;
    input?: InputType;
  }>;

  onInputChanged?: (params: {
    previousInput: InputType;
    newInput: InputType;
  }) => Promise<{ input?: InputType } | undefined>;

  getDefaultInput?: () => Promise<InputType>;

  getProfile?: (ctx: {
    output: OutputType;
    input: InputType;
    scopes: string[];
    config?: SlateAuthCallbackConfig;
  }) => Promise<{
    profile: Record<string, any>;
  }>;
};

export type SlateAuthWithNone<_InputType extends {}, _OutputType extends {}> = {
  type: 'auth.none';

  name: string;
  key: string;
};

export type SlateAuthType<InputType extends {}, OutputType extends {}> =
  | SlateAuthWithOauth<InputType, OutputType & { token: string }>
  | SlateAuthWithToken<InputType, OutputType & { token?: string }>
  | SlateAuthWithServiceAccount<InputType, OutputType>
  | SlateAuthWithCustomData<InputType, OutputType>
  | SlateAuthWithNone<InputType, OutputType>;
