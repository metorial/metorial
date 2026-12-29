import { badRequestError, ServiceError } from '@lowerdeck/error';
import { getUpstreamErrorStatus } from '@slates/provider';

type ErrorResponse = {
  status?: number;
  statusText?: string;
  data?: unknown;
};

let isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

let pushDetail = (details: string[], value: unknown) => {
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
    for (let item of value) collectDetails(item, details);
    return;
  }

  if (!isRecord(value)) {
    pushDetail(details, value);
    return;
  }

  pushDetail(details, value.message);
  pushDetail(details, value.id);
  pushDetail(details, value.error);
  pushDetail(details, value.error_description);
};

let extractHerokuMessage = (error: unknown) => {
  let response = isRecord(error) ? (error.response as ErrorResponse | undefined) : undefined;
  let details: string[] = [];

  if (isRecord(response?.data)) {
    collectDetails(response.data, details);
    collectDetails(response.data.errors, details);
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

export let herokuServiceError = (message: string) =>
  new ServiceError(badRequestError({ message }));

export let herokuApiError = (error: unknown, operation = 'request') => {
  if (error instanceof ServiceError) {
    return error;
  }

  let response = isRecord(error) ? (error.response as ErrorResponse | undefined) : undefined;
  let serviceError = herokuServiceError(
    `Heroku API ${operation} failed: ${statusLabelFor(response)}${extractHerokuMessage(error)}`
  );

  serviceError.data.reason = 'heroku_api_error';
  serviceError.data.upstreamStatus = getUpstreamErrorStatus(error);

  if (error instanceof Error) {
    serviceError.setParent(error);
  }

  return serviceError;
};
