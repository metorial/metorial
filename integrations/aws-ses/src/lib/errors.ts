import {
  buildApiServiceError,
  createApiServiceError,
  getResponseHeaderValue,
  isApiErrorRecord,
  type SlateAxiosErrorOptions,
  SlateError
} from 'slates';

export const awsSesErrorMapping: SlateAxiosErrorOptions = {
  mapAxiosError: ({ response }) => {
    const body = isApiErrorRecord(response?.data) ? response.data : undefined;
    const code =
      getResponseHeaderValue(response?.headers, 'x-amzn-errortype') ??
      body?.Code ??
      body?.code ??
      body?.__type;
    // Capture the AWS REST JSON error code before the SDK discards response headers.
    // https://smithy.io/2.0/aws/protocols/aws-restjson1-protocol.html#operation-error-serialization
    return typeof code === 'string'
      ? { upstreamCode: code.split(':')[0]?.split('#').at(-1)?.trim() }
      : undefined;
  }
};

export let awsSesApiError = (error: unknown, operation = 'request') =>
  buildApiServiceError(error, {
    providerLabel: 'AWS SES',
    operation,
    reason: 'aws_ses_api_error',
    detailKeys: [
      'message',
      'Message',
      'detail',
      'title',
      'error',
      'Error',
      'code',
      'Code',
      '__type'
    ],
    nestedKeys: ['data', 'errors'],
    extractResponse: (input, helpers) => helpers.getResponseWithBody(input),
    extractUpstreamCode: input => (SlateError.is(input) ? input.data.upstreamCode : undefined)
  });

export let requireAwsSesString = (value: unknown, label: string, action?: string) => {
  if (typeof value === 'string' && value.trim()) {
    return value;
  }

  throw createApiServiceError(`${label} is required${action ? ` for "${action}"` : ''}.`);
};

export let requireAwsSesRegion = (value: string) => {
  let region = value.trim();
  if (/^[a-z]{2}(-[a-z]+)+-\d+$/.test(region)) {
    return region;
  }

  throw createApiServiceError(
    `Invalid AWS region "${value}". Use a region code such as us-east-1 or eu-west-1.`,
    { reason: 'aws_ses_invalid_region' }
  );
};

export let requireAwsSesArray = <T>(
  value: T[] | undefined,
  label: string,
  action?: string
) => {
  if (Array.isArray(value) && value.length > 0) {
    return value;
  }

  throw createApiServiceError(
    `${label} must contain at least one item${action ? ` for "${action}"` : ''}.`
  );
};
