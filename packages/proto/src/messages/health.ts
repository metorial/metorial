import z from 'zod';
import { slatesHealthCheckResult } from '../types';
import { withRequestTraces } from './tracing';

/**
 * Authenticated health check. Runs with the session's config and auth, and verifies that the
 * provider accepts the connected credentials.
 */
export let slatesMessageHealthCheckRequest = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.literal('slates/health.check'),
  id: z.string(),
  params: z.object({})
});

export type SlatesMessageHealthCheckRequest = z.infer<typeof slatesMessageHealthCheckRequest>;

export let slatesMessageHealthCheckResponse = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.string(),
  result: withRequestTraces(slatesHealthCheckResult.shape)
});

export type SlatesMessageHealthCheckResponse = z.infer<
  typeof slatesMessageHealthCheckResponse
>;

/**
 * Public health check. Runs without config or auth, and verifies that the provider is reachable.
 */
export let slatesMessageHealthPublicCheckRequest = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.literal('slates/health.public_check'),
  id: z.string(),
  params: z.object({})
});

export type SlatesMessageHealthPublicCheckRequest = z.infer<
  typeof slatesMessageHealthPublicCheckRequest
>;

export let slatesMessageHealthPublicCheckResponse = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.string(),
  result: withRequestTraces(slatesHealthCheckResult.shape)
});

export type SlatesMessageHealthPublicCheckResponse = z.infer<
  typeof slatesMessageHealthPublicCheckResponse
>;

export type SlatesHealthRequests =
  | SlatesMessageHealthCheckRequest
  | SlatesMessageHealthPublicCheckRequest;

export type SlatesHealthResponses =
  | SlatesMessageHealthCheckResponse
  | SlatesMessageHealthPublicCheckResponse;

export let slatesHealthResponsesByMethod = {
  'slates/health.check': slatesMessageHealthCheckResponse,
  'slates/health.public_check': slatesMessageHealthPublicCheckResponse
};

export let slatesHealthRequestsByMethod = {
  'slates/health.check': slatesMessageHealthCheckRequest,
  'slates/health.public_check': slatesMessageHealthPublicCheckRequest
};
