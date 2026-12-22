import { createApiServiceError, parseWithServiceError } from 'slates';
import { z } from 'zod';

const limit = 250;
const byteLimit = 2 * 1024 * 1024;
const envelope = z.object({ type: z.string() });
const providerError = z.object({
  error: z.object({ ref_id: z.string().min(1), message: z.string().min(1) })
});

export async function readParallelEventStream<Payload>(
  response: Response,
  previous: string | null,
  parse: (
    type: string,
    value: unknown
  ) => { cursor: string; event?: { payload: Payload; idempotencyKey: string } } | null,
  label: string,
  deadline?: AbortSignal
) {
  const invalid = () =>
    createApiServiceError(`Parallel returned invalid ${label} stream data.`);
  const interrupted = () =>
    createApiServiceError(`The Parallel ${label} event stream was interrupted.`);
  const reader = response.body?.getReader();
  if (!reader) throw invalid();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const seen = new Set(previous ? [previous] : []);
  const events: { payload: Payload; idempotencyKey: string }[] = [];
  let bytes = 0;
  let frames = 0;
  let pending = '';
  let lastEventId = previous;
  const batch = (reportedError = false) => ({ events, lastEventId, reportedError });
  try {
    while (true) {
      if (deadline?.aborted) return batch();
      const read = await reader.read().catch((error: unknown) => {
        // Only a deliberate local cutoff can commit an otherwise interrupted prefix.
        if (
          deadline?.aborted &&
          (error === deadline.reason ||
            (error instanceof DOMException &&
              (error.name === 'AbortError' || error.name === 'TimeoutError')))
        ) {
          return null;
        }
        throw interrupted();
      });
      if (!read) return batch();
      const { done, value } = read;
      const remaining = byteLimit - bytes;
      const chunk = value?.subarray(0, remaining);
      const truncated = (value?.byteLength ?? 0) > remaining;
      bytes += chunk?.byteLength ?? 0;
      try {
        pending += decoder.decode(chunk, { stream: !done || truncated });
      } catch {
        throw invalid();
      }
      while (true) {
        const boundary = /\r?\n\r?\n|\r\r/.exec(pending);
        if (!boundary) break;
        const frame = pending.slice(0, boundary.index);
        pending = pending.slice(boundary.index + boundary[0].length);
        const fields = frame.split(/\r\n|\r|\n/).flatMap(line => {
          if (line.startsWith('data:')) return [line.slice('data:'.length).replace(/^ /, '')];
          return line === 'data' ? [''] : [];
        });
        if (!fields.length) continue;
        let value: unknown;
        try {
          value = JSON.parse(fields.join('\n'));
        } catch {
          throw invalid();
        }
        const { type } = parseWithServiceError(
          envelope,
          value,
          `Parallel sent an invalid ${label} stream envelope.`
        );
        if (type === 'error') {
          parseWithServiceError(
            providerError,
            value,
            `Parallel sent an invalid ${label} stream error.`
          );
          return batch(true);
        }
        const event = parse(type, value);
        if (!event || seen.has(event.cursor)) continue;
        seen.add(event.cursor);
        if (event.event) events.push(event.event);
        lastEventId = event.cursor;
        if (++frames === limit) return batch();
      }
      if (truncated) {
        if (frames) return batch();
        throw createApiServiceError(`The ${label} stream exceeded the two MiB poll limit.`);
      }
      if (done) {
        if (pending.trim()) throw interrupted();
        return batch();
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
