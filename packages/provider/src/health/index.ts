import type { SlatesHealthCheckItem, SlatesHealthStatus } from '@slates/proto';
import type { SlateContext, SlatePublicContext } from '../context';

export type SlateHealthCheckResult = {
  status?: SlatesHealthStatus;
  message?: string;
  checks?: SlatesHealthCheckItem[];
};

// A check that resolves without a result reports the provider as healthy; a check that throws
// reports it as unhealthy with the thrown error.
export type SlateHealthCheckHandler<Context> = (
  context: Context
  // biome-ignore lint/suspicious/noConfusingVoidType: lets checks be written as `async () => {}`
) => Promise<SlateHealthCheckResult | void>;

export interface SlateHealth<ConfigType extends {}, AuthType extends {}> {
  check?: SlateHealthCheckHandler<SlateContext<ConfigType, AuthType, {}>>;
  publicCheck?: SlateHealthCheckHandler<SlatePublicContext<{}>>;
}
