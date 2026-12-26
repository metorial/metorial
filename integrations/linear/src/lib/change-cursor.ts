import { z } from 'zod';
import { linearServiceError } from './errors';

/**
 * Where a reader of the change feed stands: everything before `time` is read, and of the
 * issues changed at exactly `time` those in `seen`.
 *
 * Linear's own cursor names an issue. If that issue changes between two pages, its place
 * in the order changes too and everything in between would be skipped. A time doesn't
 * move, and `seen` keeps issues which share it (a bulk edit) from being skipped or from
 * being returned forever.
 */
export type ChangeCursor = { time: string; seen: string[] };

let schema = z.object({ time: z.iso.datetime(), seen: z.array(z.string()) });

export let toLinearTime = (value: string) => {
  let time = Date.parse(value);
  if (Number.isNaN(time)) {
    throw linearServiceError('updatedAfter must be an ISO 8601 date and time.');
  }
  return new Date(time).toISOString();
};

export let encodeChangeCursor = (cursor: ChangeCursor) =>
  Buffer.from(JSON.stringify(cursor)).toString('base64url');

export let decodeChangeCursor = (value: string): ChangeCursor => {
  try {
    return schema.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
  } catch {
    throw linearServiceError('Invalid cursor. Pass a nextCursor from List Issue Changes.');
  }
};

/**
 * `seen` only counts at `time` itself: an issue in it which changes later is news again.
 * "Later" starts a millisecond on, not with `gt`, because Linear may store times more
 * finely than it prints them, and an issue read at 10:00:00.123 would then be later than
 * its own time. A second change within that same millisecond is the one thing this misses.
 */
export let changeFilter = ({ time, seen }: ChangeCursor) => ({
  updatedAt: { gte: time },
  ...(seen.length > 0
    ? {
        or: [
          { updatedAt: { gte: new Date(Date.parse(time) + 1).toISOString() } },
          { id: { nin: seen } }
        ]
      }
    : {})
});

export let advanceChangeCursor = (
  cursor: ChangeCursor,
  issues: { id: string; updatedAt: string }[]
): ChangeCursor => {
  let time = cursor.time;
  let seen = cursor.seen;
  for (let issue of issues) {
    let changed = toLinearTime(issue.updatedAt);
    // Going on from a later time would lose this issue's neighbours without a trace.
    if (changed < time) {
      throw linearServiceError('Linear returned the changes in an unexpected order.');
    }
    seen = changed === time ? [...seen, issue.id] : [issue.id];
    time = changed;
  }
  return { time, seen };
};
