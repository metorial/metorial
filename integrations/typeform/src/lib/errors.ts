import { STATUS_CODES } from 'node:http';
import { badRequestError, createError, isServiceError, ServiceError } from '@lowerdeck/error';
import { getApiErrorStatus } from '@slates/provider';

export let typeformServiceError = (message: string) =>
  new ServiceError(badRequestError({ message }));

export let typeformApiError = (action: string, error: unknown) => {
  if (isServiceError(error)) return error;

  let upstreamStatus = Number(getApiErrorStatus(error));
  let hasHttpError =
    Number.isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus <= 599;
  let status = hasHttpError ? upstreamStatus : 500;
  let details = hasHttpError
    ? `HTTP ${status} ${STATUS_CODES[status] ?? 'error'}`
    : 'No HTTP error status was available';

  const serviceError = new ServiceError(
    createError({
      status,
      code: status === 422 ? 'invalid_data' : 'typeform_api_error',
      message: `Typeform API request failed while ${action}: ${details}.`
    })
  );
  if (hasHttpError) serviceError.data.upstreamStatus = upstreamStatus;
  return serviceError;
};
