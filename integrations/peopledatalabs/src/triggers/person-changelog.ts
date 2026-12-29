import { createHash } from 'node:crypto';
import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const version = z.string().regex(/^[1-9]\d{0,3}\.[012]$/);
const ordinal = (release: string) => {
  const [major, minor] = release.split('.');
  return Number(major) * 3 + Number(minor);
};
// The list mixes monthly releases with older quarterly (major) ones. A comparison steps one
// month within the last three monthly comparisons, or one quarter from a major release. A
// major release can stay listed for quarterly use after it has left the monthly window.
// https://docs.peopledatalabs.com/docs/person-changelog-api-faqs
const nextRelease = (releases: string[], from: string) => {
  const step = (months: number) =>
    releases.find(release => ordinal(release) === ordinal(from) + months);
  if (!from.endsWith('.0')) return step(1);
  const monthly = ordinal(releases.at(-1)!) - ordinal(from) <= 3 ? step(1) : undefined;
  return monthly ?? step(3);
};
const personId = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(128);
const selectionSchema = z.object({
  personIds: z
    .array(personId)
    .min(1)
    .max(100)
    .describe('Persistent person IDs from Person Search or Person Enrichment.')
});
const checkpointSchema = z.object({
  watch: z.hash('sha256'),
  release: version
});
const versionError = z.object({
  status: z.literal(400),
  error: z.object({ valid_versions: z.array(version).min(2) })
});
const endOfResults = z.object({
  status: z.literal(404),
  error: z.object({ type: z.literal('not_found') })
});
const pageSchema = z.object({
  status: z.literal(200),
  data: z.object({
    type: z.literal('updated'),
    origin_version: version,
    current_version: version,
    scroll_token: z.string().min(1).nullable(),
    updated: z.array(
      z.object({
        id: personId,
        additional_metadata: z.object({ fields_updated: z.array(z.string()) })
      })
    )
  })
});
const eventSchema = z.object({
  personId,
  originVersion: version,
  currentVersion: version,
  fieldsUpdated: z.array(z.string())
});
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');
const eventId = (event: z.infer<typeof eventSchema>) =>
  `${event.originVersion}:${event.currentVersion}:${event.personId}`;

export const personChangelogEvents = triggerGroup(spec, {
  key: 'person_changelog',
  name: 'Person Changelog',
  description:
    'Watch selected People Data Labs records for field changes in each monthly release.',
  selectionSchema,
  eventSchema
})
  .routingMatchers(async ({ auth }) => [{ credentialFingerprint: fingerprint(auth.token) }])
  .polling({
    intervalSeconds: 3600,
    pollEvents: async ctx => {
      const { auth, config, input } = ctx;
      if (config.sandbox)
        throw createApiServiceError('Person Changelog requires a production connection.');
      const selected = selectionSchema.safeParse(input.selection);
      if (!selected.success)
        throw createApiServiceError('Select 1–100 persistent People Data Labs person IDs.');
      const ids = [...new Set(selected.data.personIds)].sort();
      const watch = fingerprint(JSON.stringify(ids));
      const parsed = checkpointSchema.safeParse(input.state);
      if (input.state != null && (!parsed.success || parsed.data.watch !== watch))
        throw createApiServiceError(
          'The saved Person Changelog checkpoint does not match the selected records.'
        );
      const client = new Client({ token: auth.token, sandbox: config.sandbox });
      // The reference documents valid_versions on an invalid release query.
      const discovered = versionError.safeParse(
        await client.personChangelog(
          {
            origin_version: '0.0',
            current_version: '0.1',
            type: 'updated'
          },
          true
        )
      );
      if (!discovered.success)
        throw createApiServiceError(
          'People Data Labs did not return valid changelog versions.'
        );
      const releases = [...new Set(discovered.data.error.valid_versions)].sort(
        (a, b) => ordinal(a) - ordinal(b)
      );
      const latest = releases.at(-1)!;
      if (!parsed.success) return { events: [], updatedState: { watch, release: latest } };
      const previous = parsed.data.release;
      if (previous === latest) return { events: [] };
      const pending = [previous];
      if (releases.includes(previous)) {
        for (let next = nextRelease(releases, previous); next; ) {
          pending.push(next);
          next = nextRelease(releases, next);
        }
      }
      if (pending.at(-1) !== latest) {
        ctx.warn('peopledatalabs_changelog_release_expired');
        return { events: [], updatedState: { watch, release: latest } };
      }
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      const requestedIds = new Set(ids);
      for (let index = 1; index < pending.length; index++) {
        const originVersion = pending[index - 1]!;
        const currentVersion = pending[index]!;
        const records = new Map<string, Set<string>>();
        const cursors = new Set<string>();
        let cursor: string | null = null;
        do {
          const response = await client.personChangelog({
            origin_version: originVersion,
            current_version: currentVersion,
            type: 'updated',
            ids,
            ...(cursor === null ? {} : { scroll_token: cursor })
          });
          // A terminal not_found can follow a nonempty page; keep its records.
          if (endOfResults.safeParse(response).success) break;
          const page = pageSchema.safeParse(response);
          if (
            !page.success ||
            page.data.data.origin_version !== originVersion ||
            page.data.data.current_version !== currentVersion
          )
            throw createApiServiceError(
              'People Data Labs returned an invalid changelog page or unexpected release.'
            );
          for (const item of page.data.data.updated) {
            if (!requestedIds.has(item.id))
              throw createApiServiceError(
                'People Data Labs returned an unrequested person ID.'
              );
            const fields = records.get(item.id) ?? new Set<string>();
            for (const field of item.additional_metadata.fields_updated) fields.add(field);
            records.set(item.id, fields);
          }
          cursor = page.data.data.scroll_token;
          if (cursor && (cursors.has(cursor) || cursors.size >= 9))
            throw createApiServiceError(
              'People Data Labs changelog pagination did not complete.'
            );
          if (cursor) cursors.add(cursor);
        } while (cursor);
        for (const [personId, fields] of records) {
          const payload = {
            personId,
            originVersion,
            currentVersion,
            fieldsUpdated: [...fields].sort()
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }
      }
      return { events, updatedState: { watch, release: latest } };
    }
  })
  .build();

export const personUpdated = SlateTrigger.create(spec, {
  key: 'person_updated',
  name: 'Person Record Updated',
  description: 'A monthly People Data Labs release changed a watched person record.'
})
  .triggerGroup(personChangelogEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['personId', 'currentVersion'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'person.updated', id: eventId(input), output: input }))
  .build();
