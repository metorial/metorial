import { badRequestError, ServiceError } from '@lowerdeck/error';
import {
  getApiErrorResponseWithBody,
  getResponseHeaderValue,
  isApiErrorRecord,
  type SlateAxiosErrorOptions,
  SlateError
} from 'slates';

export const transcribeErrorMapping: SlateAxiosErrorOptions = {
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

let addDetail = (details: string[], value: unknown) => {
  if (typeof value !== 'string') {
    return;
  }

  let trimmed = value.trim();
  if (trimmed && !details.includes(trimmed)) {
    details.push(trimmed);
  }
};

let extractTranscribeMessage = (error: unknown) => {
  let response = getApiErrorResponseWithBody(error);
  let data = response?.data;
  let details: string[] = [];

  if (isRecord(data)) {
    for (let key of ['message', 'Message', 'error', 'Error', 'code', 'Code', '__type']) {
      addDetail(details, data[key]);
    }
  } else {
    addDetail(details, data);
  }

  if (isRecord(error)) {
    for (let key of ['message', 'Message', 'name', 'code', 'Code', '__type']) {
      addDetail(details, error[key]);
    }
  }

  if (error instanceof Error) {
    addDetail(details, error.message);
  }

  return details.length > 0 ? details.join(' - ') : 'Unknown error';
};

let extractTranscribeStatus = (error: unknown) => {
  if (!isRecord(error)) {
    return undefined;
  }

  let metadata = isRecord(error.$metadata) ? error.$metadata : undefined;
  let status =
    getApiErrorResponseWithBody(error)?.status ??
    metadata?.httpStatusCode ??
    error.statusCode ??
    error.status;

  return typeof status === 'number' || typeof status === 'string' ? status : undefined;
};

let extractTranscribeCode = (error: unknown) => {
  if (SlateError.is(error)) return error.data.upstreamCode;
  if (!isRecord(error)) {
    return undefined;
  }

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

export let transcribeServiceError = (message: string) =>
  new ServiceError(badRequestError({ message }));

export let transcribeApiError = (error: unknown, operation = 'request') => {
  if (error instanceof ServiceError) {
    return error;
  }

  let response = getApiErrorResponseWithBody(error);
  let status = extractTranscribeStatus(error);
  let code = extractTranscribeCode(error);
  let statusLabel =
    status !== undefined
      ? `HTTP ${status}${response?.statusText ? ` ${response.statusText}` : ''}: `
      : '';
  let codeLabel = code ? `${code} - ` : '';
  let serviceError = transcribeServiceError(
    `Amazon Transcribe API ${operation} failed: ${statusLabel}${codeLabel}${extractTranscribeMessage(error)}`
  );

  serviceError.data.reason = 'aws_transcribe_api_error';
  serviceError.data.upstreamStatus = status;
  serviceError.data.upstreamCode = code;

  if (error instanceof Error) {
    serviceError.setParent(error);
  }

  return serviceError;
};
