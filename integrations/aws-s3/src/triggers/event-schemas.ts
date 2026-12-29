import { seenEntryKey } from 'slates';
import { z } from 'zod';

// us-east-1 buckets created before March 2018 can have uppercase letters, underscores
// and up to 255 characters.
// https://docs.aws.amazon.com/AmazonS3/latest/userguide/bucketnamingrules.html
const bucketName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,253}[A-Za-z0-9]$/)
  .refine(
    name =>
      !name.includes('..') &&
      !/^\d+\.\d+\.\d+\.\d+$/.test(name) &&
      !/(?:-s3alias|--ol-s3|\.mrap|--x-s3|--table-s3)$/.test(name)
  );
const bucketOwnerAccountId = z.string().regex(/^\d{12}$/);
const objectKey = z.string().min(1).max(1024);
const versionId = z.string().min(1).max(1024);

export const objectVersionSelection = z.object({
  bucketName: bucketName.describe(
    'Name of a versioned general-purpose bucket in the connected region.'
  ),
  bucketOwnerAccountId: bucketOwnerAccountId.describe(
    '12-digit AWS account ID of the bucket owner.'
  ),
  prefix: objectKey.describe(
    'Non-empty object key prefix, for example incoming/. Choose a narrow prefix.'
  )
});

export const versionOutput = z.object({
  bucketName,
  bucketOwnerAccountId,
  region: z.string().min(1),
  objectKey,
  versionId,
  lastModified: z.iso.datetime(),
  isLatest: z.boolean()
});

export const createdOutput = versionOutput.extend({
  sizeBytes: z.number().int().nonnegative(),
  eTag: z.string().optional(),
  storageClass: z.string().optional()
});

export const versionCreatedEvent = createdOutput.extend({
  type: z.literal('object.version_created')
});
export const deleteMarkerCreatedEvent = versionOutput.extend({
  type: z.literal('object.delete_marker_created')
});
export const objectVersionEvent = z.discriminatedUnion('type', [
  versionCreatedEvent,
  deleteMarkerCreatedEvent
]);

const listingEntry = z.object({
  Key: z.string().min(1).max(3072), // URL-encoded UTF-8 bytes.
  VersionId: versionId,
  IsLatest: z.boolean(),
  LastModified: z.date()
});

export const pageSize = 1000;
export const objectVersionPage = z.object({
  Name: bucketName,
  EncodingType: z.literal('url'),
  IsTruncated: z.boolean(),
  NextKeyMarker: listingEntry.shape.Key.optional(),
  NextVersionIdMarker: versionId.optional(),
  Versions: z
    .array(
      listingEntry.extend({
        Size: createdOutput.shape.sizeBytes,
        ETag: z.string().optional(),
        StorageClass: z.string().optional()
      })
    )
    .max(pageSize)
    .optional(),
  DeleteMarkers: z.array(listingEntry).max(pageSize).optional()
});

export const objectVersionEventId = (event: z.infer<typeof objectVersionEvent>) =>
  `s3:${seenEntryKey(
    JSON.stringify([
      event.bucketOwnerAccountId,
      event.region,
      event.bucketName,
      event.objectKey,
      event.versionId,
      event.type
    ])
  )}`;
