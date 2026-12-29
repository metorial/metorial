import { badRequestError, ServiceError } from '@lowerdeck/error';
import { getUpstreamErrorStatus } from 'slates';

type ErrorResponse = {
  status?: number;
  statusText?: string;
  data?: unknown;
};

let isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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
    for (let item of value) {
      collectDetails(item, details);
    }
    return;
  }

  if (!isRecord(value)) {
    pushDetail(details, value);
    return;
  }

  pushDetail(details, value.message);
  pushDetail(details, value.error);
  pushDetail(details, value.error_description);
  pushDetail(details, value.detail);
  pushDetail(details, value.title);
  pushDetail(details, value.status);
  collectDetails(value.errors, details);
};

let extractGrafanaMessage = (error: unknown) => {
  let response = isRecord(error) ? (error.response as ErrorResponse | undefined) : undefined;
  let details: string[] = [];

  collectDetails(response?.data, details);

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

let upstreamCodeFor = (response?: ErrorResponse) => {
  if (!isRecord(response?.data)) {
    return undefined;
  }

  let code = response.data.status ?? response.data.error;
  return typeof code === 'string' || typeof code === 'number' ? String(code) : undefined;
};

export let grafanaServiceError = (message: string) =>
  new ServiceError(badRequestError({ message }));

export let grafanaApiError = (error: unknown, operation = 'request') => {
  if (error instanceof ServiceError) {
    return error;
  }

  let response = isRecord(error) ? (error.response as ErrorResponse | undefined) : undefined;
  let status = getUpstreamErrorStatus(error);
  let serviceError = grafanaServiceError(
    `Grafana API ${operation} failed: ${statusLabelFor({ ...response, status })}${extractGrafanaMessage(error)}`
  );

  serviceError.data.reason = 'grafana_api_error';
  serviceError.data.upstreamStatus = status;
  serviceError.data.upstreamCode = upstreamCodeFor(response);

  if (error instanceof Error) {
    serviceError.setParent(error);
  }

  return serviceError;
};
