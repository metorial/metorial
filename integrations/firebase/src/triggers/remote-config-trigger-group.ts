import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  triggerGroup
} from '@slates/provider';
import { z } from 'zod';
import { RemoteConfigClient, remoteConfigVersionNumberSchema } from '../lib/remote-config';
import { spec } from '../spec';
import {
  type RemoteConfigEvent,
  remoteConfigEventId,
  remoteConfigEventSchema,
  updateTypeSchema
} from './event-schemas';

const PAGE_BUDGET = 10;
const PAGE_TIMEOUT_MS = 5000;
const RETAINED_VERSIONS = 300;
const NO_VERSION = '0';

let stateSchema = z.object({
  projectId: z.string().min(1),
  versionNumber: z.union([z.literal(NO_VERSION), remoteConfigVersionNumberSchema])
});

let invalidHistory = () =>
  createApiServiceError('Firebase returned inconsistent Remote Config version history.', {
    reason: 'firebase_remote_config_invalid_history'
  });

let requireRefreshableAuth = (refreshToken: string | undefined) => {
  if (!refreshToken) {
    throw createApiServiceError(
      'Connect with Google OAuth to monitor Remote Config versions.',
      {
        reason: 'firebase_remote_config_oauth_required'
      }
    );
  }
};

export let remoteConfigEvents = triggerGroup(spec, {
  key: 'remote_config_events',
  name: 'Remote Config Version Changes',
  description: 'Checks the client Remote Config template for publications and rollbacks.',
  eventSchema: remoteConfigEventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      requireRefreshableAuth(ctx.auth.refreshToken);
      let projectId = ctx.config.projectId;
      let client = new RemoteConfigClient({ token: ctx.auth.token, projectId });
      let requests = 0;
      let readPage = (params: Parameters<RemoteConfigClient['listVersions']>[0]) => {
        if (++requests > PAGE_BUDGET) {
          throw createApiServiceError(
            'Remote Config version history exceeded the polling page limit.',
            {
              reason: 'firebase_remote_config_page_limit'
            }
          );
        }
        return client.listVersions({ ...params, timeoutMs: PAGE_TIMEOUT_MS });
      };
      let saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Remote Config version checkpoint is invalid.',
              { reason: 'firebase_remote_config_invalid_state' }
            );
      if (saved && saved.projectId !== projectId) saved = null;

      // Pin the history to the newest version observed before paging so publishes during
      // this check are picked up by the next one.
      let newest = NO_VERSION;
      let pageToken: string | undefined;
      let headTokens = new Set<string>();
      do {
        let head = await readPage({ pageSize: 1, pageToken });
        if (head.versions[0]) {
          newest = head.versions[0].versionNumber;
          break;
        }
        pageToken = head.nextPageToken || undefined;
        assertNewPageToken(headTokens, pageToken, invalidHistory);
      } while (pageToken);

      let updatedState = { projectId, versionNumber: newest };
      if (!saved) return { events: [], updatedState };
      let checkpoint = BigInt(saved.versionNumber);
      let upper = BigInt(newest);
      if (upper < checkpoint) throw invalidHistory();
      if (upper === checkpoint) return { events: [], updatedState };

      let events: { payload: RemoteConfigEvent; idempotencyKey: string }[] = [];
      let tokens = new Set<string>();
      let expected = upper;
      let count = 0;
      pageToken = undefined;

      do {
        let history = await readPage({
          pageSize: 100,
          pageToken,
          endVersionNumber: newest
        });
        for (let version of history.versions) {
          let number = BigInt(version.versionNumber);
          if (number <= checkpoint) break;
          if (number !== expected || ++count > RETAINED_VERSIONS) throw invalidHistory();
          expected = number - 1n;
          // Legacy or unknown operations aren't claimed as either known event.
          if (!updateTypeSchema.safeParse(version.updateType).success) continue;
          let payload = parseWithServiceError(
            remoteConfigEventSchema,
            { ...version, projectId },
            'Firebase returned invalid Remote Config version metadata.',
            { reason: 'firebase_remote_config_invalid_version' }
          );
          events.push({ payload, idempotencyKey: remoteConfigEventId(payload) });
        }
        if (expected === checkpoint) break;
        pageToken = history.nextPageToken || undefined;
        assertNewPageToken(tokens, pageToken, invalidHistory);
        if (!pageToken) {
          if (!count) throw invalidHistory();
          ctx.warn({
            reason: 'firebase_remote_config_history_expired',
            message:
              'Older Remote Config versions are unavailable. Reporting the versions still retained by Firebase.'
          });
          break;
        }
      } while (pageToken);

      return { events: events.reverse(), updatedState };
    }
  })
  .routingMatchers(async ctx => {
    requireRefreshableAuth(ctx.auth.refreshToken);
    return [{ projectId: ctx.config.projectId }];
  })
  .build();
