import z from 'zod';

export let slatesHealthStatus = z.enum(['healthy', 'degraded', 'unhealthy']);

export type SlatesHealthStatus = z.infer<typeof slatesHealthStatus>;

export let slatesHealthCheckItem = z.object({
  name: z.string(),
  status: slatesHealthStatus,
  message: z.string().optional()
});

export type SlatesHealthCheckItem = z.infer<typeof slatesHealthCheckItem>;

export let slatesHealthCheckResult = z.object({
  status: slatesHealthStatus,
  message: z.string().optional(),
  checks: z.array(slatesHealthCheckItem).optional()
});

export type SlatesHealthCheckResult = z.infer<typeof slatesHealthCheckResult>;
