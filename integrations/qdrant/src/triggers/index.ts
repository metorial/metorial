import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { QdrantCloudClient } from '../lib/cloud-client';
import { spec } from '../spec';

const bound = 1000;
const id = z.string().min(1).max(512);
const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stateSchema = z.object({
  scope: z.string(),
  seen: z.array(z.string()).max(bound)
});

function changes<T>(state: unknown, scope: string, rows: { key: string; payload: T }[]) {
  const saved =
    state == null
      ? null
      : parseWithServiceError(stateSchema, state, 'The saved Qdrant checkpoint is invalid.');
  if (saved && saved.scope !== scope)
    throw createApiServiceError(
      'The selected Qdrant resource has changed. Create a new watch.'
    );
  const previous = new Set(saved?.seen);
  const unique = new Map(rows.map(row => [row.key, row.payload]));
  return {
    events: saved
      ? [...unique]
          .filter(([key]) => !previous.has(key))
          .map(([key, payload]) => ({
            payload,
            idempotencyKey: key
          }))
      : [],
    updatedState: { scope, seen: [...unique.keys()] }
  };
}

const alertSelection = z.object({
  accountId: z.uuid().describe('Account ID returned by List Accounts.'),
  clusterId: z.uuid().describe('Cluster ID returned by Manage Clusters with action list.')
});
const alertState = z.enum(['CLUSTER_ALERT_STATE_FIRING', 'CLUSTER_ALERT_STATE_RESOLVED']);
const alertRow = z.object({
  id: z.uuid(),
  state: alertState,
  type: id,
  severity: id.optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  lastFiringAt: z.iso.datetime()
});
const alertOutput = alertSelection.extend({
  alertId: z.uuid(),
  state: alertState,
  alertType: id,
  severity: id.nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  lastFiringAt: z.iso.datetime()
});
const alertEvent = alertOutput.extend({ eventId: id });

export const clusterAlerts = triggerGroup(spec, {
  key: 'cluster_alerts',
  name: 'Qdrant Cloud Cluster Alerts',
  description: 'Watch for firing and resolved alerts on a selected cloud cluster.',
  selectionSchema: alertSelection,
  eventSchema: alertEvent
})
  .routingMatchers(async ({ auth }) => {
    if (!auth.managementToken) return [];
    const accounts = await new QdrantCloudClient(auth).listAccounts();
    return (accounts.items ?? []).map(({ id: accountId }) => ({ accountId }));
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const selection = parseWithServiceError(
        alertSelection,
        input.selection,
        'Select a Qdrant Cloud account and cluster.'
      );
      const scope = digest([selection.accountId, selection.clusterId]);
      const { alerts } = parseWithServiceError(
        z.object({ alerts: z.array(alertRow).max(bound).optional() }),
        await new QdrantCloudClient({
          ...auth,
          accountId: selection.accountId
        }).listClusterAlerts(selection.clusterId),
        'Qdrant Cloud returned invalid alerts or exceeded the 1,000-row watch limit.'
      );
      return changes(
        input.state,
        scope,
        (alerts ?? []).map(row => {
          const key = `qdrant:alert:${row.id}:${row.state}`;
          return {
            key,
            payload: {
              ...selection,
              eventId: key,
              alertId: row.id,
              alertType: row.type,
              state: row.state,
              severity: row.severity ?? null,
              title: row.title ?? null,
              description: row.description ?? null,
              lastFiringAt: row.lastFiringAt
            }
          };
        })
      );
    }
  })
  .build();

const alert = (state: z.infer<typeof alertState>, key: string, name: string, type: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(clusterAlerts)
    .input(alertEvent)
    .output(alertOutput)
    .eventAttributes(['clusterId', 'alertId', 'alertType', 'severity'])
    .matches(payload => {
      const event = alertEvent.safeParse(payload);
      return event.success && event.data.state === state;
    })
    .map(async ({ input: { eventId, ...output } }) => ({ id: eventId, type, output }))
    .build();

export const clusterAlertFiring = alert(
  'CLUSTER_ALERT_STATE_FIRING',
  'cluster_alert_firing',
  'Cluster Alert Firing',
  'cluster.alert.firing'
);
export const clusterAlertResolved = alert(
  'CLUSTER_ALERT_STATE_RESOLVED',
  'cluster_alert_resolved',
  'Cluster Alert Resolved',
  'cluster.alert.resolved'
);
