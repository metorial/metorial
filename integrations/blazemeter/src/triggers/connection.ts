export const getMonitoringToken = (auth: {
  token: string;
  runscopeToken?: string;
  apiKeyId?: string;
  apiKeySecret?: string;
}) => {
  if (auth.runscopeToken) return auth.runscopeToken;
  if (!auth.token || auth.apiKeyId || auth.apiKeySecret) return undefined;
  // Older OAuth and API key connections both stored only `token`.
  const encoded = Buffer.from(auth.token, 'base64');
  const legacyBasic =
    encoded.toString('base64') === auth.token && encoded.toString().includes(':');
  return legacyBasic ? undefined : auth.token;
};
