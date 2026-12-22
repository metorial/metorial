import { ServiceError } from '@lowerdeck/error';
import {
  buildApiServiceError,
  getApiErrorResponseWithBody,
  getUpstreamErrorStatus,
  isApiErrorRecord
} from 'slates';

const receivedRangeExpired = 'resend_received_email_range_expired';
const retentionMessage = 'The requested date range is outside your data retention window.';

export const isResendReceivedRangeExpired = (error: unknown) =>
  error instanceof ServiceError &&
  error.data.reason === receivedRangeExpired &&
  getUpstreamErrorStatus(error) === 422 &&
  error.data.upstreamCode === 'validation_error';

export let resendApiError = (error: unknown, operation = 'request') => {
  const response = getApiErrorResponseWithBody(error);
  const body = response?.data;
  // https://resend.com/docs/api-reference/emails/list-received-emails#errors
  const expired =
    Number(response?.status) === 422 &&
    isApiErrorRecord(body) &&
    body.name === 'validation_error' &&
    body.message === retentionMessage;
  return buildApiServiceError(error, {
    providerLabel: 'Resend',
    operation,
    reason: expired ? receivedRangeExpired : 'resend_api_error',
    extractResponse: expired ? () => response : undefined,
    detailKeys: ['message', 'name', 'code', 'statusCode'],
    nestedKeys: ['errors'],
    extractUpstreamCode: (_input, response, helpers) => {
      if (!helpers.isRecord(response?.data)) return undefined;

      if (typeof response.data.name === 'string') return response.data.name;
      if (typeof response.data.code === 'string') return response.data.code;

      return undefined;
    }
  });
};
