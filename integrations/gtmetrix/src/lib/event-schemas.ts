import { z } from 'zod';

const id = z.string().min(1);
export const pageId = z.string().regex(/^[A-Za-z0-9_-]+$/);
export const timestamp = z.number().int().nonnegative();

export const activityRow = z.object({
  type: z.literal('test'),
  id,
  attributes: z.object({
    state: z.enum(['queued', 'started', 'error', 'completed']),
    source: z.enum(['api', 'on-demand', 'monitored']),
    url: z.string().nullish(),
    page: pageId.nullish(),
    report: id.nullish(),
    created: timestamp,
    started: timestamp.nullish(),
    finished: timestamp.nullish(),
    error: z.string().nullish(),
    browser: id,
    location: id
  })
});

export const alertRow = z.object({
  type: z.literal('performance_alert_event'),
  id,
  attributes: z.object({
    timestamp,
    report_id: id.nullish(),
    alerts: z.array(
      z.union([
        z.object({ metric: id, operator: id, threshold: z.number(), value: z.number() }),
        z.object({ error: id, error_slug: id })
      ])
    )
  })
});

export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({
    data: z.array(item),
    links: z.object({ next: z.string().nullish() }).nullish(),
    meta: z.object({ curr_page: z.coerce.number().int().positive() })
  });
