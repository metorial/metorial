import { PipedriveClient } from './client';
import { pipedriveServiceError } from './errors';

export interface SlateContext {
  config: { companyDomain: string };
  auth: {
    token: string;
    companyDomain?: string;
    refreshToken?: string;
    expiresAt?: string;
    oauthClientId?: string;
    authType?: 'oauth' | 'api_token';
  };
}

export let isApiTokenAuth = (auth: SlateContext['auth']) =>
  auth.authType === 'api_token' ||
  (auth.authType === undefined &&
    auth.oauthClientId === undefined &&
    auth.refreshToken === undefined &&
    auth.expiresAt === undefined &&
    auth.companyDomain === undefined);

export let createClient = (ctx: SlateContext): PipedriveClient => {
  let companyDomain = ctx.auth.companyDomain || ctx.config.companyDomain;
  if (!companyDomain) {
    throw pipedriveServiceError('companyDomain is required to call the Pipedrive API.');
  }

  return new PipedriveClient({
    token: ctx.auth.token,
    companyDomain,
    isApiToken: isApiTokenAuth(ctx.auth)
  });
};
