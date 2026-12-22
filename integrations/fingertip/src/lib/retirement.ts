import { createApiServiceError } from 'slates';

export const FINGERTIP_SUNSET_DATE = '2026-05-01';
export const FINGERTIP_SUNSET_URL = 'https://fingertip.com/sunset';
export const FINGERTIP_RETIREMENT_MESSAGE =
  'Fingertip closed on May 1, 2026 and joined Linktree. Its API is no longer available. See https://fingertip.com/sunset.';

export const rejectFingertipOperation = (): never => {
  throw createApiServiceError(FINGERTIP_RETIREMENT_MESSAGE, {
    reason: 'fingertip_shutdown'
  });
};
