import { z } from 'zod';

export const utcTimestamp = z
  .string()
  .transform(value => (/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`))
  .pipe(z.iso.datetime({ offset: true }))
  .transform(value => new Date(value).toISOString());
