import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { NpmRegistryClient } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  packageName: z
    .string()
    .trim()
    .max(214)
    .regex(/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i)
    .describe('Exact npm package name, including its scope for a scoped package.')
});
const eventSchema = z.object({
  packageName: z.string(),
  version: z.string(),
  publishedAt: z.string(),
  tags: z.array(z.string())
});
const metadataSchema = z.object({
  name: z.string(),
  time: z.record(z.string(), z.string()),
  versions: z.record(z.string(), z.unknown()),
  'dist-tags': z.record(z.string(), z.string())
});
const stateSchema = selectionSchema.extend({
  baseline: z.number().int(),
  checkedThrough: z.number().int(),
  seen: z.array(z.object({ version: z.string(), published: z.number().int() }))
});
const overlap = 60 * 60 * 1_000;
const eventId = (packageName: string, version: string) => `${packageName}@${version}`;

export let packageReleases = triggerGroup(spec, {
  key: 'package_releases',
  name: 'Package Releases',
  description: 'Watch an npm package for new versions, including prereleases.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let { packageName } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select an npm package to watch.'
      );
      let previous =
        ctx.input.state === null
          ? null
          : parseWithServiceError(stateSchema, ctx.input.state, 'Invalid npm polling state.');
      if (previous && previous.packageName !== packageName)
        throw createApiServiceError('The saved npm polling state belongs to another package.');
      if (previous && previous.checkedThrough < previous.baseline)
        throw createApiServiceError('The saved npm polling checkpoint is out of order.');

      let now = Date.now();
      let registry = new NpmRegistryClient({ token: ctx.auth.token });
      let metadata = parseWithServiceError(
        metadataSchema,
        await registry.getPackageMetadata(packageName),
        'npm returned invalid package release metadata.'
      );
      if (metadata.name !== packageName)
        throw createApiServiceError('npm returned metadata for a different package.');
      let baseline = previous?.baseline ?? now;
      let checkedThrough = Math.max(now, previous?.checkedThrough ?? now);
      let from = Math.max(baseline, (previous?.checkedThrough ?? now) - overlap);
      let seen = new Map((previous?.seen ?? []).map(item => [item.version, item.published]));
      let current: { version: string; published: number }[] = [];
      for (let [version, timestamp] of Object.entries(metadata.time)) {
        if (
          version === 'created' ||
          version === 'modified' ||
          !Object.hasOwn(metadata.versions, version)
        )
          continue;
        let published = Date.parse(timestamp);
        if (!Number.isFinite(published))
          throw createApiServiceError(
            'npm returned an invalid version publication timestamp.'
          );
        if (published <= baseline || published < from || published > now || seen.has(version))
          continue;
        seen.set(version, published);
        current.push({ version, published });
      }

      current.sort((a, b) => a.published - b.published || a.version.localeCompare(b.version));
      return {
        events: current.map(({ version, published }) => ({
          idempotencyKey: eventId(packageName, version),
          payload: {
            packageName,
            version,
            publishedAt: new Date(published).toISOString(),
            tags: Object.keys(metadata['dist-tags'])
              .filter(tag => metadata['dist-tags'][tag] === version)
              .sort()
          }
        })),
        updatedState: {
          packageName,
          baseline,
          checkedThrough,
          seen: [...seen]
            .filter(([, published]) => published >= checkedThrough - overlap)
            .map(([version, published]) => ({ version, published }))
        }
      };
    }
  })
  .routingMatchers(async () => []) // Polls use the current connection and selected package.
  .build();

export let packageVersionPublished = SlateTrigger.create(spec, {
  key: 'package_version_published',
  name: 'Package Version Published',
  description: 'Runs when a new version of the selected npm package is observed.'
})
  .triggerGroup(packageReleases)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['packageName', 'version', 'tags'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'package.version_published',
    id: eventId(input.packageName, input.version),
    output: input
  }))
  .build();
