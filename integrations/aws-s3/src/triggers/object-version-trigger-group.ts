import {
  assertNewPageToken,
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { S3Client } from '../lib/client';
import { hasS3ErrorCode } from '../lib/errors';
import { spec } from '../spec';
import {
  objectVersionEvent,
  objectVersionEventId,
  objectVersionPage,
  objectVersionSelection,
  pageSize
} from './event-schemas';

const MAX_PAGES = 20;
const MAX_SEEN = 5000;
// A multipart upload carries the time it was started, so look back generously.
const OVERLAP_MS = 24 * 60 * 60 * 1000;
const stateSchema = z.object({
  scope: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  startedAt: z.number().int(),
  since: z.number().int(),
  floor: z.number().int(),
  seen: z.array(seenEntrySchema).max(MAX_SEEN),
  resume: z
    .object({
      keyMarker: z.string(),
      versionIdMarker: z.string().optional(),
      scanStartedAt: z.number().int()
    })
    .optional()
});

const decodeListedKey = (key: string) => {
  try {
    // S3 encodes spaces as '+' and literal plus signs as %2B.
    return decodeURIComponent(key.replaceAll('+', '%20'));
  } catch {
    throw createApiServiceError('S3 returned an invalid URL-encoded object key.', {
      reason: 'aws_s3_poll_key_encoding_invalid'
    });
  }
};

export const objectVersionEvents = triggerGroup(spec, {
  key: 'object_version_events',
  name: 'S3 Object Version Events',
  description:
    'Watch new object versions and delete markers under one prefix in a versioned bucket.',
  selectionSchema: objectVersionSelection,
  eventSchema: objectVersionEvent
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { bucketName, bucketOwnerAccountId, prefix } = parseWithServiceError(
        objectVersionSelection,
        ctx.input.selection,
        'Choose a versioned S3 bucket, its owner account ID, and a non-empty prefix.',
        { reason: 'aws_s3_poll_selection_invalid' }
      );
      let region = ctx.config.region;
      let scope = seenEntryKey(
        JSON.stringify([bucketOwnerAccountId, region, bucketName, prefix])
      );
      let saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved S3 object version snapshot is invalid.',
              { reason: 'aws_s3_poll_state_invalid' }
            );
      let previous = saved?.scope === scope ? saved : undefined;
      let now = Date.now();
      let startedAt = previous?.startedAt ?? now;
      let floor = previous?.floor ?? startedAt;
      let since = previous?.since ?? startedAt;
      let cutoff = Math.max(startedAt, floor, since - OVERLAP_MS);
      let resume = previous?.resume;
      let scanStartedAt = resume?.scanStartedAt ?? now;
      let seen = new Map((previous?.seen ?? []).map(entry => [entry.key, entry]));
      let client = new S3Client({ ...ctx.auth, region });
      if (
        (await client.getBucketVersioning(bucketName, bucketOwnerAccountId)).status !==
        'Enabled'
      )
        throw createApiServiceError('The selected S3 bucket must have versioning enabled.', {
          reason: 'aws_s3_poll_versioning_required'
        });

      let events: { payload: z.infer<typeof objectVersionEvent>; idempotencyKey: string }[] =
        [];
      let cursors = new Set<string>();
      let KeyMarker = resume?.keyMarker;
      let VersionIdMarker = resume?.versionIdMarker;
      for (let page = 0; page < MAX_PAGES; page++) {
        let response: unknown;
        try {
          response = await client.listObjectVersionPage({
            Bucket: bucketName,
            ExpectedBucketOwner: bucketOwnerAccountId,
            Prefix: prefix,
            EncodingType: 'url',
            MaxKeys: pageSize,
            KeyMarker,
            VersionIdMarker
          });
        } catch (error) {
          if (page > 0 || !resume || !hasS3ErrorCode(error, 'InvalidArgument')) throw error;
          // The saved marker is no longer accepted, for example its version was removed.
          ctx.warn('aws_s3_poll_page_marker_reset');
          KeyMarker = undefined;
          VersionIdMarker = undefined;
          continue;
        }
        let listing = parseWithServiceError(
          objectVersionPage,
          response,
          'S3 returned an invalid object version page.',
          { reason: 'aws_s3_poll_page_invalid' }
        );
        if (
          listing.Name !== bucketName ||
          (listing.Versions?.length ?? 0) + (listing.DeleteMarkers?.length ?? 0) > pageSize
        )
          throw createApiServiceError(
            'S3 returned a version list outside the requested bucket or page size.',
            {
              reason: 'aws_s3_poll_page_mismatch'
            }
          );

        let entries = [
          ...(listing.Versions ?? []).map(item => ({
            item,
            type: 'object.version_created' as const
          })),
          ...(listing.DeleteMarkers ?? []).map(item => ({
            item,
            type: 'object.delete_marker_created' as const
          }))
        ];
        for (const { item, type } of entries) {
          let objectKey = decodeListedKey(item.Key);
          if (!objectKey.startsWith(prefix))
            throw createApiServiceError('S3 returned a key outside the watched prefix.', {
              reason: 'aws_s3_poll_prefix_mismatch'
            });
          // Unversioned history uses a replaceable "null" identifier.
          if (item.VersionId === 'null') continue;
          let common = {
            bucketName,
            bucketOwnerAccountId,
            region,
            objectKey,
            versionId: item.VersionId,
            lastModified: item.LastModified.toISOString(),
            isLatest: item.IsLatest
          };
          let payload =
            type === 'object.version_created'
              ? {
                  type,
                  ...common,
                  sizeBytes: item.Size,
                  eTag: item.ETag?.replace(/^"(.*)"$/, '$1'),
                  storageClass: item.StorageClass
                }
              : { type, ...common };
          let idempotencyKey = objectVersionEventId(payload);
          let at = item.LastModified.getTime();
          let key = seenEntryKey(idempotencyKey);
          if (!previous || at <= cutoff || seen.has(key)) continue;
          seen.set(key, { key, at });
          events.push({ payload, idempotencyKey });
        }

        // The first check only records the start time.
        if (!listing.IsTruncated || !previous) {
          KeyMarker = undefined;
          break;
        }
        if (!listing.NextKeyMarker)
          throw createApiServiceError('S3 did not return a key marker for the next page.', {
            reason: 'aws_s3_poll_page_marker_missing'
          });
        KeyMarker = decodeListedKey(listing.NextKeyMarker);
        VersionIdMarker = listing.NextVersionIdMarker;
        assertNewPageToken(cursors, JSON.stringify([KeyMarker, VersionIdMarker]), () =>
          createApiServiceError('S3 repeated an object version page marker.', {
            reason: 'aws_s3_poll_page_marker_repeated'
          })
        );
      }

      // A longer listing is resumed on the next check; the window moves once it is exhausted.
      let complete = KeyMarker === undefined;
      let kept = pruneSeenEntries(seen.values(), {
        cutoff: complete ? Math.max(startedAt, floor, scanStartedAt - OVERLAP_MS) : cutoff,
        maxEntries: MAX_SEEN
      });
      // Narrow the look-back instead of repeating entries that no longer fit.
      if (complete && kept.length === MAX_SEEN) {
        ctx.warn('aws_s3_poll_lookback_narrowed');
        floor = Math.max(floor, Math.min(kept[kept.length - 1]!.at, scanStartedAt));
      }
      return {
        events,
        updatedState: {
          scope,
          startedAt,
          since: complete ? scanStartedAt : since,
          floor,
          seen: kept,
          ...(KeyMarker === undefined
            ? {}
            : {
                resume: {
                  keyMarker: KeyMarker,
                  versionIdMarker: VersionIdMarker,
                  scanStartedAt
                }
              })
        }
      };
    }
  })
  // The bucket owner and prefix are enforced during the connection's read-only poll.
  .routingMatchers(async ctx => [
    { region: ctx.config.region, credentialId: seenEntryKey(ctx.auth.accessKeyId) }
  ])
  .build();
