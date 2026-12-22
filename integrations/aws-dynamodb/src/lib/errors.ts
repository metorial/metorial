import { badRequestError, ServiceError } from '@lowerdeck/error';
import {
  getApiErrorResponseWithBody,
  getResponseHeaderValue,
  isApiErrorRecord,
  type SlateAxiosErrorOptions,
  SlateError
} from 'slates';

export const dynamoDbErrorMapping: SlateAxiosErrorOptions = {
  mapAxiosError: ({ response }) => {
    const body = isApiErrorRecord(response?.data) ? response.data : undefined;
    const code =
      getResponseHeaderValue(response?.headers, 'x-amzn-errortype') ??
      body?.code ??
      body?.__type ??
      body?.Code;
    // https://smithy.io/2.0/aws/protocols/aws-json-1_0-protocol.html#operation-error-serialization
    return typeof code === 'string'
      ? { upstreamCode: code.split(':')[0]?.split('#').at(-1)?.trim() }
      : undefined;
  }
};

let isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

let pushString = (messages: string[], value: unknown) => {
  if (typeof value !== 'string') return;

  let trimmed = value.trim();
  if (trimmed && !messages.includes(trimmed)) {
    messages.push(trimmed);
  }
};

let extractDynamoDbMessage = (error: unknown) => {
  let response = getApiErrorResponseWithBody(error);
  let data = response?.data;
  let messages: string[] = [];

  if (isRecord(data)) {
    for (let key of ['message', 'Message', 'error', 'Error', 'code', 'Code', '__type']) {
      pushString(messages, data[key]);
    }
  } else {
    pushString(messages, data);
  }

  if (isRecord(error)) {
    for (let key of ['message', 'Message', 'name', 'Code', 'code', '__type']) {
      pushString(messages, error[key]);
    }
  }

  if (error instanceof Error) {
    pushString(messages, error.message);
  }

  return messages.length > 0 ? [...new Set(messages)].join(' - ') : 'Unknown error';
};

let extractDynamoDbStatus = (error: unknown) => {
  if (!isRecord(error)) return undefined;

  let response = getApiErrorResponseWithBody(error);
  let metadata = isRecord(error.$metadata) ? error.$metadata : undefined;
  let status =
    response?.status ?? metadata?.httpStatusCode ?? error.statusCode ?? error.status;

  return typeof status === 'number' || typeof status === 'string' ? status : undefined;
};

let extractDynamoDbCode = (error: unknown) => {
  if (SlateError.is(error)) return error.data.upstreamCode;
  if (!isRecord(error)) return undefined;

  if (typeof error.Code === 'string') return error.Code;
  if (typeof error.code === 'string' && !error.code.startsWith('upstream.')) {
    return error.code;
  }
  if (typeof error.name === 'string' && error.name !== 'Error') return error.name;

  let response = getApiErrorResponseWithBody(error);
  let data = response?.data;
  if (isRecord(data)) {
    if (typeof data.Code === 'string') return data.Code;
    if (typeof data.code === 'string') return data.code;
    if (typeof data.__type === 'string') return data.__type.split('#').at(-1);
  }

  return undefined;
};

export let dynamoDbServiceError = (message: string) =>
  new ServiceError(badRequestError({ message }));

export let dynamoDbApiError = (error: unknown, operation = 'request') => {
  if (error instanceof ServiceError) {
    return error;
  }

  let response = getApiErrorResponseWithBody(error);
  let status = extractDynamoDbStatus(error);
  let code = extractDynamoDbCode(error);
  let statusLabel =
    status !== undefined
      ? `HTTP ${status}${response?.statusText ? ` ${response.statusText}` : ''}: `
      : '';
  let codeLabel = code ? `${code} - ` : '';
  let serviceError = dynamoDbServiceError(
    `Amazon DynamoDB API ${operation} failed: ${statusLabel}${codeLabel}${extractDynamoDbMessage(error)}`
  );

  serviceError.data.reason = 'aws_dynamodb_api_error';
  serviceError.data.upstreamStatus = status;
  serviceError.data.upstreamCode = code;

  if (error instanceof Error) {
    serviceError.setParent(error);
  }

  return serviceError;
};
