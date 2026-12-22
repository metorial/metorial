import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const eventSchema = z.object({
  logicblockId: z.string(),
  name: z.string(),
  result: z.boolean(),
  previousResult: z.boolean().nullable(),
  active: z.boolean().optional(),
  updatedAt: z.string().optional()
});
const rowSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullish(),
  result: z.boolean().nullish(),
  active: z.boolean().nullish(),
  updated_at: z.string().nullish()
});
const stateSchema = z.object({
  account: z.string(),
  blocks: z.record(z.string(), z.tuple([z.boolean().nullable(), z.number()]))
});

export let logicblockResults = triggerGroup(spec, {
  key: 'logicblock_results',
  name: 'Logicblock Results',
  eventSchema
})
  .routingMatchers(async ctx => [{ account: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let account = seenEntryKey(ctx.auth.token);
      let saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Apilio logicblock checkpoint is invalid.'
            );
      let state = saved?.account === account ? saved : null;
      let rows = parseWithServiceError(
        z.array(rowSchema),
        await new Client(ctx.auth).listLogicblocks(),
        'Apilio returned an invalid logicblock list.'
      );
      let events: { idempotencyKey: string; payload: z.infer<typeof eventSchema> }[] = [];
      let blocks: z.infer<typeof stateSchema>['blocks'] = {};
      for (let row of rows) {
        let previous = state?.blocks[row.id];
        let result = row.result ?? previous?.[0] ?? null;
        let changes = previous?.[1] ?? 0;
        if (previous && result !== null && result !== previous[0]) {
          changes++;
          events.push({
            idempotencyKey: `${account}:${row.id}:${changes}`,
            payload: {
              logicblockId: row.id,
              name: row.name ?? '',
              result,
              previousResult: previous[0],
              active: row.active ?? undefined,
              updatedAt: row.updated_at ?? undefined
            }
          });
        }
        blocks[row.id] = [result, changes];
      }
      return { events, updatedState: { account, blocks } };
    }
  })
  .build();

export let logicblockResultChanged = SlateTrigger.create(spec, {
  key: 'logicblock_result_changed',
  name: 'Logicblock Result Changed',
  description: 'The last evaluation result of a logicblock changes between true and false.'
})
  .triggerGroup(logicblockResults)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['logicblockId', 'result'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'logicblock.result_changed',
    id: `${input.logicblockId}:${input.updatedAt ?? ''}:${input.result}`,
    output: input
  }))
  .build();
