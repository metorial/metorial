import { WorkatoClient } from './client';

type ClientContext = {
  auth: { token: string; dataCenter?: string };
  config: Record<string, unknown>;
};
export const resolveDataCenter = ({ auth, config }: ClientContext) =>
  auth.dataCenter ?? (typeof config.dataCenter === 'string' ? config.dataCenter : 'us');
export const createClient = (ctx: ClientContext) =>
  new WorkatoClient({
    token: ctx.auth.token,
    dataCenter: resolveDataCenter(ctx)
  });
