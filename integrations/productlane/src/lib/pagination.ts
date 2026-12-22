import { createApiServiceError } from 'slates';
import { z } from 'zod';
import type { Page } from './client';

export const pageInput = {
  take: z.number().optional().describe('Number of records to return (default 50, max 200)'),
  cursor: z
    .string()
    .optional()
    .describe('nextCursor from the previous page; keep the same filters'),
  skip: z
    .number()
    .optional()
    .describe('No longer supported by Productlane. Omit it and page with cursor.')
};

export const pageParams = (input: { take?: number; cursor?: string; skip?: number }) => {
  if (input.skip) {
    throw createApiServiceError(
      'Productlane no longer supports skipping records. Omit skip and pass the nextCursor of the previous page as cursor.'
    );
  }
  return { limit: input.take, cursor: input.cursor };
};

export const nextCursorOutput = z
  .string()
  .optional()
  .describe('Pass as cursor to get the next page');

export const pageResult = (result: Page) => ({
  hasMore: result.page.has_more,
  nextCursor: result.page.cursor ?? undefined
});
