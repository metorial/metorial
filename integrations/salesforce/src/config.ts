import { defineVersionedSchema, SlateConfig } from 'slates';
import { z } from 'zod';
import { salesforceServiceError } from './lib/errors';

export let salesforceEnvironmentSchema = z.enum(['production', 'sandbox', 'custom']);

export type SalesforceEnvironment = z.infer<typeof salesforceEnvironmentSchema>;

export type SalesforceConfig = {
  apiVersion: string;
  environment: SalesforceEnvironment;
  customDomain?: string;
};

let isSalesforceEnvironment = (value: unknown): value is SalesforceEnvironment =>
  salesforceEnvironmentSchema.safeParse(value).success;

export let refineSalesforceCustomDomain = (
  value: { environment?: SalesforceEnvironment; customDomain?: string },
  ctx: z.RefinementCtx
) => {
  if (value.environment === 'custom' && !value.customDomain?.trim()) {
    ctx.addIssue({
      code: 'custom',
      path: ['customDomain'],
      message: 'Salesforce customDomain is required when environment is custom.'
    });
  }
};

let salesforceHostSuffixes = [
  'salesforce.com',
  'force.com',
  'cloudforce.com',
  'salesforce.mil',
  'salesforce-setup.com',
  'salesforce-sites.com',
  'my.site.com',
  'database.com',
  'sfcrmproducts.cn',
  'sfcrmapps.cn'
];

export let isSalesforceHost = (host: string) =>
  salesforceHostSuffixes.some(suffix => host === suffix || host.endsWith(`.${suffix}`));

export let normalizeSalesforceCustomDomain = (customDomain: string) => {
  let raw = customDomain.trim().toLowerCase();

  if (!raw) {
    throw salesforceServiceError(
      'Salesforce customDomain is required when environment is custom.'
    );
  }

  let host: string;
  try {
    host = raw.includes('://') ? new URL(raw).hostname : raw.split('/')[0]!;
  } catch {
    throw salesforceServiceError(`Invalid Salesforce customDomain: ${customDomain}`);
  }

  host = host.replace(/\.$/, '');

  if (!host || !/^[a-z0-9.-]+$/.test(host)) {
    throw salesforceServiceError(`Invalid Salesforce customDomain: ${customDomain}`);
  }

  if (host.endsWith('.my')) {
    host = `${host}.salesforce.com`;
  } else if (!host.includes('.')) {
    host = `${host}.my.salesforce.com`;
  }

  if (!isSalesforceHost(host)) {
    throw salesforceServiceError(
      `Salesforce customDomain must be a Salesforce domain (such as acme.my.salesforce.com): ${customDomain}`
    );
  }

  return host;
};

export let normalizeSalesforceInstanceUrl = (instanceUrl: unknown) => {
  let parsed: URL | undefined;
  if (typeof instanceUrl === 'string') {
    try {
      parsed = new URL(instanceUrl.trim());
    } catch {
      parsed = undefined;
    }
  }

  if (
    !parsed ||
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    !isSalesforceHost(parsed.hostname.toLowerCase())
  ) {
    throw salesforceServiceError(
      'Salesforce returned an instance URL that is not an https Salesforce domain. Re-authorize the connection.'
    );
  }

  return parsed.origin;
};

export let normalizeSalesforceConfig = (
  value: Partial<SalesforceConfig> & Record<string, any>
): SalesforceConfig => {
  let environment = isSalesforceEnvironment(value.environment)
    ? value.environment
    : 'production';

  let config: SalesforceConfig = {
    apiVersion: typeof value.apiVersion === 'string' ? value.apiVersion : 'v62.0',
    environment
  };

  if (environment === 'custom') {
    if (typeof value.customDomain !== 'string') {
      throw salesforceServiceError(
        'Salesforce customDomain is required when environment is custom.'
      );
    }

    config.customDomain = normalizeSalesforceCustomDomain(value.customDomain);
  }

  return config;
};

let salesforceConfigBaseSchema = z.object({
  environment: salesforceEnvironmentSchema.optional(),
  customDomain: z.string().optional(),
  apiVersion: z.string()
});

let salesforceConfigV1Schema = z
  .object({
    environment: salesforceEnvironmentSchema
      .default('production')
      .describe('Salesforce OAuth environment to use for authorization and token refresh'),
    customDomain: z
      .string()
      .optional()
      .describe(
        'Custom Salesforce My Domain for custom OAuth environments. Accepts a bare prefix, *.my value, full host, or URL.'
      ),
    apiVersion: z
      .string()
      .default('v62.0')
      .describe('Salesforce REST API version to use (e.g., v62.0)')
  })
  .superRefine(refineSalesforceCustomDomain);

let salesforceConfigV2Schema = z
  .object({
    environment: salesforceEnvironmentSchema.describe(
      'Salesforce OAuth environment to use for authorization and token refresh'
    ),
    customDomain: z
      .string()
      .optional()
      .describe(
        'Custom Salesforce My Domain for custom OAuth environments. Accepts a bare prefix, *.my value, full host, or URL.'
      ),
    apiVersion: z
      .string()
      .default('v62.0')
      .describe('Salesforce REST API version to use (e.g., v62.0)')
  })
  .superRefine(refineSalesforceCustomDomain);

export let salesforceConfigSchema = defineVersionedSchema(salesforceConfigBaseSchema).versions(
  [salesforceConfigV1Schema, salesforceConfigV2Schema]
);

export let config = SlateConfig.create(salesforceConfigSchema)
  .inheritFrom([
    {
      id: 'environment',
      sources: [
        {
          from: 'credentials',
          fields: {
            environment: 'environment',
            customDomain: 'customDomain'
          },
          requiredSourceFields: ['environment']
        }
      ]
    }
  ])
  .getDefaultConfig(() => normalizeSalesforceConfig({}))
  .onConfigChanged(({ newConfig }) => ({
    config: normalizeSalesforceConfig(newConfig)
  }));
