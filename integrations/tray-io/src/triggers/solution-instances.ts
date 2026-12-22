import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { clientConfig, type TrayCredential, TrayGraphqlClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1).max(1024);
const output = z.object({
  solutionInstanceId: id,
  solutionId: id.optional(),
  owner: id,
  name: z.string(),
  enabled: z.boolean(),
  created: z.iso.datetime({ offset: true })
});
const instant = z.number().int().min(1).max(8_640_000_000_000_000);
const cursor = z.string().min(1).max(4096);
const checkpoint = z.object({
  region: z.string(),
  through: instant,
  scan: z.object({ end: instant, after: cursor }).optional()
});
const identity = (credential: TrayCredential) => ({
  credential: createHash('sha256')
    .update(JSON.stringify([credential.region, credential.tokenType, credential.token]))
    .digest('hex')
});

// https://tray.ai/documentation/developer/embedded-apis/solution-instances
export const solutionInstances = triggerGroup(spec, {
  key: 'solution_instances',
  name: 'Solution Instances',
  description: 'Watch new Tray Embedded solution instances visible to the connected token.',
  eventSchema: output
})
  .routingMatchers(async ctx => [identity(clientConfig(ctx))])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const credential = clientConfig(ctx);
      const binding = { region: credential.region };
      const client = new TrayGraphqlClient(credential);
      const previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'Invalid Tray solution instance checkpoint.'
            );
      if (previous && previous.region !== binding.region)
        throw createApiServiceError(
          'The Tray solution instance checkpoint belongs to a different region.'
        );
      const now = Date.now();
      if (!previous) {
        await client.listSolutionInstanceSummaries({ first: 1 });
        return { events: [], updatedState: { ...binding, through: now } };
      }
      const end = previous.scan?.end ?? now - 120_000;
      if (end <= previous.through) return { events: [] };
      let after = previous.scan?.after;
      const seen = new Set(after === undefined ? [] : [after]);
      const events = new Map<
        string,
        { payload: z.infer<typeof output>; idempotencyKey: string }
      >();
      for (let page = 0; page < 4; page++) {
        const result = await client.listSolutionInstanceSummaries({
          first: 100,
          ...(after ? { after } : {})
        });
        for (const raw of result.items) {
          const instance = parseWithServiceError(
            output,
            raw,
            'Tray returned an invalid solution instance.'
          );
          const created = Date.parse(instance.created);
          if (created > previous.through && created <= end)
            events.set(instance.solutionInstanceId, {
              payload: instance,
              idempotencyKey: instance.solutionInstanceId
            });
        }
        if (!result.pageInfo.hasNextPage) {
          after = undefined;
          break;
        }
        after = parseWithServiceError(
          cursor,
          result.pageInfo.endCursor,
          'Tray returned an invalid solution instance cursor.'
        );
        if (seen.has(after))
          throw createApiServiceError('Tray solution instance pagination repeated a cursor.');
        seen.add(after);
      }
      return {
        events: [...events.values()],
        updatedState: after
          ? { ...previous, scan: { end, after } }
          : { ...binding, through: end }
      };
    }
  })
  .build();

export const solutionInstanceCreated = SlateTrigger.create(spec, {
  key: 'solution_instance_created',
  name: 'Solution Instance Created',
  description: 'Runs when a new Tray Embedded solution instance is observed.'
})
  .triggerGroup(solutionInstances)
  .input(output)
  .output(output)
  .eventAttributes(['solutionInstanceId', 'solutionId', 'owner', 'enabled'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'solution_instance.created',
    id: input.solutionInstanceId,
    output: input
  }))
  .build();
