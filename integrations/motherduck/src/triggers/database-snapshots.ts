import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import {
  createMotherDuckClient,
  MOTHERDUCK_REGIONS,
  type MotherDuckRegion
} from '../lib/client';
import { spec } from '../spec';

const uuid = z.uuid();
const timestamp = z.iso.datetime({ precision: 6 });
const user = z.object({ user_id: z.string().min(1) });
const identity = z.object({ userId: user.shape.user_id, region: z.enum(MOTHERDUCK_REGIONS) });
const snapshot = z.object({
  databaseId: uuid,
  databaseName: z.string().min(1),
  snapshotId: uuid,
  snapshotName: z.string().nullable(),
  createdAt: timestamp,
  ownerUserId: uuid
});
const checkpoint = identity.extend({
  through: timestamp,
  after: z.object({ snapshotId: uuid, databaseId: uuid }).optional()
});
const BATCH_SIZE = 200;
const SETTLE_MS = 120_000;
const isoMicros = (ms: number) => new Date(ms).toISOString().replace(/Z$/, '000Z');
const invalid = (message: string) => createApiServiceError(message);
const connectedIdentity = async (
  client: ReturnType<typeof createMotherDuckClient>,
  region: MotherDuckRegion
) => {
  const { rows } = await client.query('SELECT user_id FROM MD_USER_INFO()');
  const { user_id: userId } = parseWithServiceError(
    user,
    rows[0],
    'MotherDuck did not return the connected user ID.'
  );
  return { userId, region };
};

// Keep microseconds as text: pg's timestamp mapping to Date loses precision.
// The UUID tie-breakers ensure equal timestamps are not lost between batches.
const statement = `
  SELECT database_id::VARCHAR AS "databaseId", database_name AS "databaseName",
         snapshot_id::VARCHAR AS "snapshotId", snapshot_name AS "snapshotName",
         strftime(created_ts, '%Y-%m-%dT%H:%M:%S.%fZ') AS "createdAt",
         user_id::VARCHAR AS "ownerUserId"
  FROM MD_INFORMATION_SCHEMA.DATABASE_SNAPSHOTS
  WHERE (created_ts, snapshot_id::VARCHAR, database_id::VARCHAR)
      > ($1::TIMESTAMP, $2::VARCHAR, $3::VARCHAR)
    AND created_ts <= $4::TIMESTAMP
  ORDER BY created_ts, snapshot_id::VARCHAR, database_id::VARCHAR
  LIMIT ${BATCH_SIZE + 1}
`;
const eventKey = (row: z.infer<typeof snapshot>) =>
  JSON.stringify([row.databaseId, row.snapshotId]);

export const databaseSnapshots = triggerGroup(spec, {
  key: 'database_snapshots',
  name: 'Database Snapshots',
  description: 'Watch for new MotherDuck snapshots visible to your account.',
  eventSchema: snapshot
})
  .routingMatchers(async ctx => [
    await connectedIdentity(
      createMotherDuckClient(ctx.auth.token, ctx.auth.region),
      ctx.auth.region
    )
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { token, region } = ctx.auth;
      const client = createMotherDuckClient(token, region);
      const owner = await connectedIdentity(client, region);
      const now = Date.now();
      if (ctx.input.state === null)
        return { events: [], updatedState: { ...owner, through: isoMicros(now) } };

      const saved = checkpoint.safeParse(ctx.input.state);
      if (
        !saved.success ||
        saved.data.userId !== owner.userId ||
        saved.data.region !== owner.region
      )
        throw invalid(
          'The snapshot checkpoint does not match the connected MotherDuck account.'
        );

      const { through, after } = saved.data;
      const until = isoMicros(now - SETTLE_MS);
      if (until < through || (until === through && !after)) return { events: [] };
      // "~" sorts after every UUID, so a completed timestamp is excluded.
      const { rows } = await client.query(statement, [
        through,
        after?.snapshotId ?? '~',
        after?.databaseId ?? '~',
        until
      ]);
      const batch = parseWithServiceError(
        z.array(snapshot).max(BATCH_SIZE + 1),
        rows,
        'MotherDuck returned invalid snapshot metadata.'
      );
      let previous = `${through}/${after?.snapshotId ?? '~'}/${after?.databaseId ?? '~'}`;
      for (const row of batch) {
        const key = `${row.createdAt}/${row.snapshotId}/${row.databaseId}`;
        if (row.createdAt > until || key <= previous)
          throw invalid(
            'MotherDuck returned snapshots outside the requested order or time range.'
          );
        previous = key;
      }

      const delivered = batch.slice(0, BATCH_SIZE);
      const last = delivered.at(-1);
      return {
        events: delivered.map(payload => ({ payload, idempotencyKey: eventKey(payload) })),
        updatedState:
          batch.length > BATCH_SIZE && last
            ? {
                ...owner,
                through: last.createdAt,
                after: { snapshotId: last.snapshotId, databaseId: last.databaseId }
              }
            : { ...owner, through: until }
      };
    }
  })
  .build();

export const snapshotCreated = SlateTrigger.create(spec, {
  key: 'snapshot_created',
  name: 'Database Snapshot Created'
})
  .triggerGroup(databaseSnapshots)
  .input(snapshot)
  .output(snapshot)
  .eventAttributes(['databaseId', 'snapshotId', 'ownerUserId'])
  .matches(payload => snapshot.safeParse(payload).success)
  .map(async ctx => ({ type: 'snapshot.created', id: eventKey(ctx.input), output: ctx.input }))
  .build();
