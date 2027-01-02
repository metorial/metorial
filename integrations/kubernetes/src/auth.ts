import { SlateAuth } from 'slates';
import { parse } from 'yaml';
import { z } from 'zod';
import { kubernetesServiceError } from './lib/errors';

export let auth = SlateAuth.create()
  .output(
    z.object({
      token: z.string().describe('Bearer token for Kubernetes API authentication'),
      clientCertificate: z
        .string()
        .optional()
        .describe('PEM-encoded client certificate for mTLS authentication'),
      clientKey: z
        .string()
        .optional()
        .describe('PEM-encoded client private key for mTLS authentication'),
      caCertificate: z
        .string()
        .optional()
        .describe('PEM-encoded CA certificate to verify the API server')
    })
  )
  .addTokenAuth({
    type: 'auth.token',
    name: 'Bearer Token',
    key: 'bearer_token',
    inputSchema: z.object({
      token: z
        .string()
        .describe('Kubernetes bearer token (Service Account token or other JWT)'),
      caCertificate: z
        .string()
        .optional()
        .describe('PEM-encoded CA certificate to verify the API server')
        .meta({ format: 'multiline' })
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: ctx.input.token,
          caCertificate: ctx.input.caCertificate
        }
      };
    }
  })
  .addCustomAuth({
    type: 'auth.custom',
    name: 'Client Certificate',
    key: 'client_certificate',
    inputSchema: z.object({
      clientCertificate: z
        .string()
        .describe('PEM-encoded client certificate signed by the cluster CA')
        .meta({ format: 'multiline' }),
      clientKey: z
        .string()
        .describe('PEM-encoded client private key')
        .meta({ format: 'multiline' }),
      caCertificate: z
        .string()
        .optional()
        .describe('PEM-encoded CA certificate to verify the API server')
        .meta({ format: 'multiline' })
    }),
    getOutput: async ctx => {
      return {
        output: {
          token: '',
          clientCertificate: ctx.input.clientCertificate,
          clientKey: ctx.input.clientKey,
          caCertificate: ctx.input.caCertificate
        }
      };
    }
  })
  .addCustomAuth({
    type: 'auth.custom',
    name: 'Kubeconfig',
    key: 'kubeconfig',
    inputSchema: z.object({
      kubeconfig: z
        .string()
        .describe('Full kubeconfig file contents (YAML). The current-context will be used.')
        .meta({ format: 'multiline' })
    }),
    getOutput: async ctx => {
      let parsed = parseKubeconfig(ctx.input.kubeconfig);
      return {
        output: {
          token: parsed.token || '',
          clientCertificate: parsed.clientCertificate,
          clientKey: parsed.clientKey,
          caCertificate: parsed.caCertificate
        }
      };
    }
  });

let parseKubeconfig = (
  raw: string
): {
  token?: string;
  clientCertificate?: string;
  clientKey?: string;
  caCertificate?: string;
} => {
  let config: any;
  try {
    // The failsafe schema keeps unquoted names and tokens such as `123` as text.
    config = parse(raw, { logLevel: 'error', prettyErrors: false, schema: 'failsafe' });
  } catch {
    // YAML errors can quote lines containing credentials.
    throw kubernetesServiceError('Kubeconfig must be valid YAML.');
  }

  let currentContext = config?.['current-context'];
  if (typeof currentContext !== 'string' || !currentContext) {
    throw kubernetesServiceError('Kubeconfig must include current-context.');
  }

  let named = (entries: unknown, name: unknown) => {
    if (!Array.isArray(entries) || typeof name !== 'string' || !name) return;
    let matches = entries.filter(entry => entry?.name === name);
    return matches.length === 1 ? matches[0] : undefined;
  };
  let context = named(config.contexts, currentContext)?.context;
  let contextUser = context?.user;
  let user = named(config.users, contextUser)?.user;
  let cluster = named(config.clusters, context?.cluster)?.cluster;
  if (!user || !context?.cluster) {
    throw kubernetesServiceError(
      `Kubeconfig current-context "${currentContext}" must reference a cluster and user.`
    );
  }

  let decoded = (entry: Record<string, unknown> | undefined, key: string) => {
    let value = entry?.[key];
    return typeof value === 'string' && value ? decodeKubeconfigBase64(value, key) : undefined;
  };
  let result = {
    token: typeof user.token === 'string' ? user.token : undefined,
    clientCertificate: decoded(user, 'client-certificate-data'),
    clientKey: decoded(user, 'client-key-data'),
    caCertificate: decoded(cluster, 'certificate-authority-data')
  };

  if (!result.token && (!result.clientCertificate || !result.clientKey)) {
    throw kubernetesServiceError(
      `Kubeconfig user "${contextUser}" must include a bearer token or client certificate and key data.`
    );
  }

  return result;
};

let decodeKubeconfigBase64 = (value: string, fieldName: string) => {
  try {
    return atob(value);
  } catch (error) {
    let serviceError = kubernetesServiceError(`Kubeconfig ${fieldName} is not valid base64.`);
    if (error instanceof Error) {
      serviceError.setParent(error);
    }
    throw serviceError;
  }
};
