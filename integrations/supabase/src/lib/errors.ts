import { buildApiServiceError, createApiServiceError } from 'slates';

export let supabaseApiError = (error: unknown, operation = 'request') =>
  buildApiServiceError(error, {
    providerLabel: 'Supabase',
    operation,
    reason: 'supabase_api_error',
    detailKeys: ['message', 'error', 'reason', 'code', 'statusCode'],
    nestedKeys: ['errors'],
    extractUpstreamCode: (_input, response, helpers) =>
      helpers.isRecord(response?.data) && typeof response.data.code === 'string'
        ? response.data.code
        : undefined
  });

export let projectRefPattern = /^[a-z0-9]{20}$/;

export let assertValidProjectRef = (projectRef: string) => {
  if (typeof projectRef !== 'string' || !projectRefPattern.test(projectRef)) {
    throw createApiServiceError(
      'projectRef is invalid; it must be a 20-character lowercase alphanumeric Supabase project reference.'
    );
  }
};

let hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

export let encodePathSegment = (value: string, label: string) => {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value === '.' ||
    value === '..' ||
    hasControlChars(value) ||
    /[/\\?#]/.test(value)
  ) {
    throw createApiServiceError(
      `${label} is invalid; it must be a non-empty path segment without "/", "\\", "?", "#", control characters, or dot segments.`
    );
  }

  return encodeURIComponent(value);
};

export let requireProjectRef = (projectRef: string | undefined) => {
  if (!projectRef) {
    throw createApiServiceError(
      'projectRef is required; provide it as input or set it in the configuration.'
    );
  }

  assertValidProjectRef(projectRef);
  return projectRef;
};

export let requireField = <T>(value: T | undefined | null, label: string, action?: string) => {
  if (value === undefined || value === null || value === '') {
    throw createApiServiceError(
      `${label} is required${action ? ` for ${action} action` : ''}.`
    );
  }

  return value;
};
