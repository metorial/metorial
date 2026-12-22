import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const definition = z.object({
  name: z.string().min(1),
  id: z.string().nullish(),
  environment: z.object({ id: z.string().nullish(), name: z.string().nullish() }).nullish(),
  killed: z.boolean().nullish(),
  defaultTreatment: z.string().nullish(),
  trafficAllocation: z.number().nullish(),
  lastUpdateTime: z.number()
});
const output = definition.extend({ workspaceId: z.string() });
const pageSchema = z.object({ objects: z.array(z.unknown()), totalCount: z.number() });
const stateSchema = z.object({
  scope: z.string(),
  flags: z.record(z.string(), z.number())
});

const scopeOf = (ctx: {
  auth: { token: string };
  config: { workspaceId?: string; environmentId?: string };
}) => {
  const { workspaceId, environmentId } = ctx.config;
  if (!workspaceId || !environmentId)
    throw createApiServiceError(
      'Set the default workspace ID and environment ID on this connection to watch flag changes.'
    );
  return {
    workspaceId,
    environmentId,
    scope: seenEntryKey(JSON.stringify([ctx.auth.token, workspaceId, environmentId]))
  };
};

export const flagEvents = triggerGroup(spec, {
  key: 'flag_events',
  name: 'Feature Flag Events',
  eventSchema: output
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { workspaceId, environmentId, scope } = scopeOf(ctx);
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Split flag checkpoint is invalid.'
            );
      // A changed workspace or environment starts a new baseline.
      const state = saved?.scope === scope ? saved : null;
      const client = new Client(ctx.auth);
      const flags: Record<string, number> = { ...state?.flags };
      const events: { payload: z.infer<typeof output>; idempotencyKey: string }[] = [];

      for (let page = 0; page < 40; page++) {
        const response = parseWithServiceError(
          pageSchema,
          await client.listFlagDefinitions(workspaceId, environmentId, {
            offset: page * 50,
            limit: 50
          }),
          'Split returned an invalid flag definition page.'
        );
        for (const value of response.objects) {
          const parsed = definition.safeParse(value);
          if (!parsed.success) {
            ctx.warn('split_flag_skipped');
            continue;
          }
          const item = parsed.data;
          if (state && flags[item.name] !== item.lastUpdateTime)
            events.push({
              idempotencyKey: `${environmentId}:${item.name}:${item.lastUpdateTime}`,
              payload: { ...item, workspaceId }
            });
          flags[item.name] = item.lastUpdateTime;
        }
        if (response.objects.length === 0 || (page + 1) * 50 >= response.totalCount)
          return { events, updatedState: { scope, flags } };
      }
      ctx.warn('split_flags_truncated');
      return { events, updatedState: { scope, flags } };
    }
  })
  .build();

export const flagChanged = SlateTrigger.create(spec, {
  key: 'feature_flag_changed',
  name: 'Feature Flag Changed',
  description:
    'A feature flag definition was added or updated in the configured environment, including kills.'
})
  .triggerGroup(flagEvents)
  .input(output)
  .output(output)
  .eventAttributes(['name', 'killed'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'feature_flag.changed',
    id: `${input.name}:${input.lastUpdateTime}`,
    output: input
  }))
  .build();
