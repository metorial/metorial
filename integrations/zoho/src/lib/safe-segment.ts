import { createApiServiceError } from 'slates';

export let safeSegment = (value: string) => {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value === '.' ||
    value === '..' ||
    /[/\\?#]/.test(value)
  ) {
    throw createApiServiceError('Invalid identifier supplied for Zoho request path.');
  }

  return encodeURIComponent(value);
};
