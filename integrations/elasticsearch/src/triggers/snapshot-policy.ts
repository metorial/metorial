import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { ElasticsearchClient } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  policyId: z
    .string()
    // Elasticsearch allows dots and other punctuation; wildcards and separators stay excluded.
    .regex(/^(?!_)(?!\.{1,2}$)[^\\/*?"<>| ,]{1,255}$/)
    .describe('Exact snapshot lifecycle policy ID, with no wildcards.')
});
const clusterSchema = z.object({ cluster_uuid: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
const attemptSchema = z.object({
  snapshot_name: z.string().min(1).max(255),
  time: z.number().int().nonnegative().max(8_640_000_000_000_000)
});
const policySchema = z.object({
  last_success: attemptSchema.nullish(),
  last_failure: attemptSchema.nullish()
});
const stateSchema = selectionSchema.extend({
  clusterId: clusterSchema.shape.cluster_uuid,
  success: attemptSchema.nullable(),
  failure: attemptSchema.nullable()
});
const outcomes = ['success', 'failure'] as const;
const outputSchema = selectionSchema.extend({
  clusterId: stateSchema.shape.clusterId,
  outcome: z.enum(outcomes),
  snapshotName: attemptSchema.shape.snapshot_name,
  recordedAt: z.string().datetime()
});
const eventSchema = outputSchema.extend({ eventId: z.string() });

export const snapshotPolicy = triggerGroup(spec, {
  key: 'snapshot_policy',
  name: 'Snapshot Lifecycle Policy',
  description: 'Watch the latest successful and failed snapshot attempts of one policy.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ endpoint: auth.baseUrl }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const selected = selectionSchema.safeParse(input.selection);
      if (!selected.success)
        throw createApiServiceError('Select one snapshot lifecycle policy.');
      const { policyId } = selected.data;
      const saved = stateSchema.safeParse(input.state);
      if (input.state != null && (!saved.success || saved.data.policyId !== policyId)) {
        throw createApiServiceError('Invalid checkpoint for the selected snapshot policy.');
      }

      const client = new ElasticsearchClient(auth);
      const cluster = clusterSchema.safeParse(await client.getClusterInfo());
      if (!cluster.success || cluster.data.cluster_uuid === '_na_') {
        throw createApiServiceError('Elasticsearch did not return an established cluster ID.');
      }
      const clusterId = cluster.data.cluster_uuid;
      if (saved.success && saved.data.clusterId !== clusterId) {
        throw createApiServiceError(
          'The selected snapshot policy belongs to a different cluster.'
        );
      }
      const response = z
        .record(z.string(), policySchema)
        .safeParse(await client.getSnapshotLifecyclePolicy(policyId));
      const policy =
        response.success && Object.hasOwn(response.data, policyId)
          ? response.data[policyId]
          : undefined;
      if (!response.success || !policy || Object.keys(response.data).length !== 1) {
        throw createApiServiceError(
          'Elasticsearch did not return the selected snapshot policy.'
        );
      }
      const attempts = { success: policy.last_success, failure: policy.last_failure };
      const updatedState: z.infer<typeof stateSchema> = {
        policyId,
        clusterId,
        success: saved.success ? saved.data.success : null,
        failure: saved.success ? saved.data.failure : null
      };
      const events = outcomes.flatMap(outcome => {
        const attempt = attempts[outcome];
        const previous = updatedState[outcome];
        if (
          !attempt ||
          (previous &&
            (attempt.time < previous.time ||
              (attempt.time === previous.time &&
                attempt.snapshot_name === previous.snapshot_name)))
        )
          return [];
        updatedState[outcome] = attempt;
        if (!saved.success) return [];
        const eventId = JSON.stringify([
          clusterId,
          policyId,
          outcome,
          attempt.snapshot_name,
          attempt.time
        ]);
        return [
          {
            idempotencyKey: eventId,
            payload: {
              eventId,
              clusterId,
              policyId,
              outcome,
              snapshotName: attempt.snapshot_name,
              recordedAt: new Date(attempt.time).toISOString()
            }
          }
        ];
      });
      return { events, updatedState };
    }
  })
  .build();

export const snapshotAttemptRecorded = SlateTrigger.create(spec, {
  key: 'snapshot_attempt_recorded',
  name: 'Snapshot Attempt Recorded',
  description: 'Fires for a newly observed successful or failed snapshot attempt.'
})
  .triggerGroup(snapshotPolicy)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['clusterId', 'policyId', 'outcome', 'snapshotName'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    type: output.outcome === 'success' ? 'snapshot.succeeded' : 'snapshot.failed',
    id: eventId,
    output
  }))
  .build();
