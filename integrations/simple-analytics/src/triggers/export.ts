import { createApiServiceError, parseWithServiceError } from 'slates';
import { z } from 'zod';
import type { ClientConfig } from '../lib/client';
import { type ExportParams, getExportDownloadDetails } from '../lib/export';

export const activityResponseByteLimit = 2 * 1024 * 1024;
const exportSchema = z.object({ datapoints: z.array(z.unknown()) });

export const readActivityExport = async (auth: ClientConfig, params: ExportParams) => {
  const { url, headers, query } = getExportDownloadDetails(auth, {
    ...params,
    format: 'json'
  });
  let response: Response;
  try {
    response = await fetch(`${url}?${new URLSearchParams(query)}`, {
      headers: { ...headers, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000)
    });
  } catch {
    throw createApiServiceError('Could not fetch the Simple Analytics activity export.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw createApiServiceError(
      `Simple Analytics activity export returned HTTP ${response.status}.`,
      { reason: 'simple_analytics_api_error', upstreamStatus: response.status }
    );
  }
  const reader = response.body?.getReader();
  if (!reader)
    throw createApiServiceError('Simple Analytics returned an empty activity export.');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read().catch(() => {
        throw createApiServiceError('The Simple Analytics activity export was interrupted.');
      });
      if (done) break;
      bytes += value.byteLength;
      if (bytes > activityResponseByteLimit) {
        throw createApiServiceError('The Simple Analytics activity export exceeded 2 MiB.');
      }
      try {
        text += decoder.decode(value, { stream: true });
      } catch {
        throw createApiServiceError('Simple Analytics returned invalid activity export text.');
      }
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text + decoder.decode());
    } catch {
      throw createApiServiceError('Simple Analytics returned invalid activity export JSON.');
    }
    return parseWithServiceError(
      exportSchema,
      raw,
      'Simple Analytics returned an invalid activity export.'
    ).datapoints;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
};
