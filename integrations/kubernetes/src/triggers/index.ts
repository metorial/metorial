import { assertNewPageToken, parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { createKubeClient } from '../lib/client';
import { kubernetesServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 100;
const pageBudget = 10;
const namespaceSchema = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/);
const selectionSchema = z.object({
  namespace: namespaceSchema.describe(
    'Namespace to watch. Use Manage Namespaces to list namespaces.'
  )
});
const eventUid = z.string().min(1).max(64);
const objectReference = z.object({
  kind: z.string().optional(),
  namespace: z.string().optional(),
  name: z.string().optional(),
  uid: z.string().optional()
});
const pageSchema = z.object({
  apiVersion: z.literal('events.k8s.io/v1'),
  kind: z.literal('EventList'),
  metadata: z.object({
    resourceVersion: z.string().min(1),
    continue: z.string().max(8192).optional()
  }),
  items: z
    .array(
      z.object({
        metadata: z.object({
          uid: eventUid,
          name: z.string().min(1),
          namespace: namespaceSchema,
          creationTimestamp: z.iso.datetime()
        }),
        type: z.string(),
        eventTime: z.iso.datetime().nullish(),
        reason: z.string().optional(),
        note: z.string().optional(),
        regarding: objectReference.optional()
      })
    )
    .max(pageSize)
});
const stateSchema = z.object({
  clusterUrl: z.string().max(512),
  namespace: namespaceSchema,
  activeUids: z.array(eventUid).max(pageSize * pageBudget)
});
const outputSchema = z.object({
  eventUid,
  eventName: z.string(),
  namespace: namespaceSchema,
  observedAt: z.iso.datetime(),
  reason: z.string().optional(),
  note: z.string().optional(),
  regarding: objectReference.optional()
});
const eventSchema = outputSchema.extend({ kind: z.literal('kubernetes.event.warning') });
type WarningEvent = z.infer<typeof eventSchema>;

const clusterIdentity = (clusterUrl: string, skipTlsVerify?: boolean) => {
  const parsed = URL.canParse(clusterUrl) ? new URL(clusterUrl) : null;
  if (
    !parsed ||
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    skipTlsVerify ||
    clusterUrl.length > 512
  ) {
    throw kubernetesServiceError(
      'Warning events require an HTTPS cluster URL with TLS verification enabled.'
    );
  }
  return parsed.href.replace(/\/+$/, '');
};

export let namespaceEvents = triggerGroup(spec, {
  key: 'namespace_events',
  name: 'Kubernetes Namespace Events',
  description: 'Checks a namespace for new Kubernetes Warning events.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { namespace } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Kubernetes namespace.'
      );
      const clusterUrl = clusterIdentity(ctx.config.clusterUrl, ctx.config.skipTlsVerify);
      const previous = parseWithServiceError(
        stateSchema.nullable(),
        ctx.input.state,
        'Kubernetes warning checkpoint is invalid.'
      );
      if (
        previous &&
        (previous.clusterUrl !== clusterUrl || previous.namespace !== namespace)
      ) {
        throw kubernetesServiceError(
          'The warning checkpoint belongs to a different cluster or namespace.'
        );
      }

      const client = createKubeClient({ ...ctx.config, clusterUrl }, ctx.auth);
      const seen = new Set(previous?.activeUids);
      const active = new Set<string>();
      const events: { payload: WarningEvent; idempotencyKey: string }[] = [];
      const pageTokens = new Set<string>();
      let continueToken: string | undefined;
      let resourceVersion: string | undefined;

      for (let i = 0; i < pageBudget; i++) {
        const page = parseWithServiceError(
          pageSchema,
          await client.listResources('events', {
            namespace,
            fieldSelector: 'type=Warning',
            limit: pageSize,
            continueToken
          }),
          'Kubernetes returned an invalid Event list.'
        );
        if (resourceVersion && resourceVersion !== page.metadata.resourceVersion) {
          throw kubernetesServiceError(
            'Kubernetes returned inconsistent pages for the warning snapshot.'
          );
        }
        resourceVersion = page.metadata.resourceVersion;
        for (const event of page.items) {
          if (event.metadata.namespace !== namespace) {
            throw kubernetesServiceError(
              'Kubernetes returned an event outside the selected namespace.'
            );
          }
          const uid = event.metadata.uid;
          if (event.type !== 'Warning' || active.has(uid)) continue;
          active.add(uid);
          if (!previous || seen.has(uid)) continue;
          events.push({
            idempotencyKey: `${clusterUrl}:${namespace}:${uid}`,
            payload: {
              kind: 'kubernetes.event.warning',
              eventUid: uid,
              eventName: event.metadata.name,
              namespace,
              observedAt: event.eventTime ?? event.metadata.creationTimestamp,
              reason: event.reason,
              note: event.note,
              regarding: event.regarding
            }
          });
        }
        continueToken = page.metadata.continue;
        if (!continueToken) {
          return { events, updatedState: { clusterUrl, namespace, activeUids: [...active] } };
        }
        assertNewPageToken(pageTokens, continueToken, () =>
          kubernetesServiceError('Kubernetes repeated a Warning continuation token.')
        );
      }
      // Kubernetes continuation tokens can expire before the next 15-minute poll.
      // Retry from a fresh consistent list without committing a partial snapshot.
      throw kubernetesServiceError(
        'Too many Kubernetes warnings to scan this namespace in one check.'
      );
    }
  })
  .routingMatchers(async ctx => [
    {
      clusterUrl: clusterIdentity(ctx.config.clusterUrl, ctx.config.skipTlsVerify)
    }
  ])
  .build();

export let namespaceWarning = SlateTrigger.create(spec, {
  key: 'namespace_warning',
  name: 'Kubernetes Namespace Warning',
  description: 'Triggers for new Warning event objects in the selected namespace.'
})
  .triggerGroup(namespaceEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['namespace', 'eventUid', 'reason'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({
    type: kind,
    id: `${output.namespace}:${output.eventUid}`,
    output
  }))
  .build();
