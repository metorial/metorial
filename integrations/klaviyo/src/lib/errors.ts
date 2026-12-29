import { badRequestError, ServiceError } from '@lowerdeck/error';
import { getUpstreamErrorStatus } from 'slates';

type ErrorResponse = {
  status?: number;
  statusText?: string;
  data?: unknown;
};

let isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

let addDetail = (details: string[], value: unknown) => {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return;
  }

  let detail = String(value).trim();
  if (detail && !details.includes(detail)) {
    details.push(detail);
  }
};

let collectDetails = (value: unknown, details: string[]) => {
  if (Array.isArray(value)) {
    for (let item of value) {
      collectDetails(item, details);
    }
    return;
  }

  if (!isRecord(value)) {
    addDetail(details, value);
    return;
  }

  addDetail(details, value.detail);
  addDetail(details, value.title);
  addDetail(details, value.message);
  addDetail(details, value.code);
  addDetail(details, value.status);
  collectDetails(value.errors, details);
};

let extractKlaviyoMessage = (error: unknown) => {
  let response = isRecord(error) ? (error.response as ErrorResponse | undefined) : undefined;
  let details: string[] = [];

  if (isRecord(response?.data)) {
    collectDetails(response.data.errors, details);
    collectDetails(response.data.error, details);
    collectDetails(response.data.message, details);
  } else {
    collectDetails(response?.data, details);
  }

  if (details.length > 0) {
    return details.join(' - ');
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return 'Unknown error';
};

let statusLabelFor = (response?: ErrorResponse) =>
  response?.status !== undefined
    ? `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}: `
    : '';

export let klaviyoServiceError = (message: string) =>
  new ServiceError(badRequestError({ message }));

export let klaviyoApiError = (error: unknown, operation = 'request') => {
  if (error instanceof ServiceError) {
    return error;
  }

  let response = isRecord(error) ? (error.response as ErrorResponse | undefined) : undefined;
  let serviceError = klaviyoServiceError(
    `Klaviyo API ${operation} failed: ${statusLabelFor(response)}${extractKlaviyoMessage(error)}`
  );
  serviceError.data.reason = 'klaviyo_api_error';
  serviceError.data.upstreamStatus = getUpstreamErrorStatus(error);

  if (error instanceof Error) {
    serviceError.setParent(error);
  }

  return serviceError;
};
