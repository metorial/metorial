import { pruneSeenEntries, seenEntryKey, seenEntrySchema } from 'slates';
import { z } from 'zod';

const stateSchema = z.object({
  scope: z.string(),
  floor: z.number(),
  since: z.number(),
  seen: z.array(seenEntrySchema),
  resume: z.object({ cursor: z.string(), until: z.number() }).optional()
});

export async function pollWindow<T>(options: {
  state: unknown;
  scope: string;
  overlap: number;
  lag?: number;
  pages: number;
  read: (window: { from: number; until: number; cursor?: string }) => Promise<{
    rows: { key: string; at: number; payload: T }[];
    next?: string;
  }>;
}) {
  const { scope, overlap } = options;
  const now = Date.now() - (options.lag ?? 0);
  const saved = stateSchema.safeParse(options.state);
  if (!saved.success || saved.data.scope !== scope)
    return { events: [], updatedState: { scope, floor: now, since: now, seen: [] } };

  const { floor } = saved.data;
  const from = Math.max(floor, saved.data.since - overlap);
  const until = saved.data.resume?.until ?? Math.max(now, saved.data.since);
  const seen = new Map(saved.data.seen.map(entry => [entry.key, entry.at]));
  const events: { payload: T; idempotencyKey: string }[] = [];
  let cursor = saved.data.resume?.cursor;

  for (let page = 0; page < options.pages; page++) {
    const result = await options.read({ from, until, cursor });
    for (const row of result.rows) {
      const key = seenEntryKey(row.key);
      if (row.at < from || seen.has(key)) continue;
      seen.set(key, row.at);
      events.push({ payload: row.payload, idempotencyKey: row.key });
    }
    cursor = result.next;
    if (!cursor) break;
  }

  const since = cursor ? saved.data.since : until;
  return {
    events,
    updatedState: {
      scope,
      floor,
      since,
      seen: pruneSeenEntries(
        [...seen].map(([key, at]) => ({ key, at })),
        { cutoff: since - overlap, maxEntries: 5_000 }
      ),
      ...(cursor ? { resume: { cursor, until } } : {})
    }
  };
}
