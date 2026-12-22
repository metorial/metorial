import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { createApiServiceError } from 'slates';

// Space request starts slightly beyond 250 ms to stay under 4/s in a rolling second.
const spacingMs = 260;
const maxCredentials = 256;
const maxPendingPerCredential = 16;
type Queue = { tail: Promise<void>; nextStart: number; pending: number };
const queues = new Map<string, Queue>();

const busy = () =>
  createApiServiceError('Memberspot polling is busy. Retry the poll shortly.', {
    reason: 'memberspot_poll_rate_queue_full'
  });

export async function runMemberspotPollRequest<T>(
  credentialFingerprint: string,
  send: () => Promise<T>
) {
  let queue = queues.get(credentialFingerprint);
  if (!queue) {
    const now = performance.now();
    for (const [fingerprint, entry] of queues) {
      if (entry.pending === 0 && entry.nextStart <= now) queues.delete(fingerprint);
    }
    if (queues.size >= maxCredentials) throw busy();
    queue = { tail: Promise.resolve(), nextStart: 0, pending: 0 };
    queues.set(credentialFingerprint, queue);
  }
  const gate = queue;
  if (gate.pending >= maxPendingPerCredential) throw busy();
  gate.pending++;

  const started = gate.tail.then(async () => {
    // Measure from the actual previous start, so an event-loop pause cannot bunch queued requests.
    for (
      let wait = Math.ceil(gate.nextStart - performance.now());
      wait > 0;
      wait = Math.ceil(gate.nextStart - performance.now())
    ) {
      await delay(wait);
    }
    gate.nextStart = performance.now() + spacingMs;
    // The queue serializes admission, not upstream response completion.
    return { response: send() };
  });
  const settled = () => {
    gate.pending--;
  };
  gate.tail = started.then(settled, settled);
  return (await started).response;
}
