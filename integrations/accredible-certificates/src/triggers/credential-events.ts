import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const PAGE_BUDGET = 5;
const DAY_MS = 86_400_000;
const reason = 'accredible_credential_poll';
const id = z.union([z.string().min(1), z.number().int().positive()]).transform(String);
const timestamp = z.string().datetime({ offset: true });
const cursor = z.string().min(1).max(4096);
const rowSchema = z.object({
  id,
  issuer_id: id,
  group: z.object({ id, name: z.string().nullish() }),
  name: z.string().nullish(),
  created_at: timestamp,
  updated_at: timestamp,
  approve: z.boolean()
});
const pageSchema = z.object({
  credentials: z.array(z.unknown()),
  meta: z.object({ cursor: cursor.nullish(), count: z.number().int().nonnegative() })
});
const selectionSchema = z.object({
  groupId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .optional()
    .describe(
      'Optional credential group ID. Find it with list_groups; omit it to watch all credentials visible to the API key.'
    )
});
const stateSchema = z.object({
  identity: z.string(),
  checkpoint: z.number().int(),
  pending: z.object({ through: z.number().int(), cursor }).optional()
});
const eventSchema = z.object({
  eventId: z.string(),
  environment: z.string(),
  issuerId: z.string(),
  credentialId: z.string(),
  groupId: z.string(),
  groupName: z.string().optional(),
  name: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  approved: z.boolean()
});

export const credentialEvents = triggerGroup(spec, {
  key: 'credential_events',
  name: 'Credential Events',
  eventSchema,
  selectionSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const selected = selectionSchema.safeParse(ctx.input.selection ?? {});
      if (!selected.success)
        throw createApiServiceError('Select a valid Accredible credential group.', { reason });
      const { groupId } = selected.data;
      const environment = ctx.auth.environment ?? 'production_us';
      const client = new Client(ctx.auth);
      const issuerId = String((await client.getIssuer()).id);
      const identity = JSON.stringify([environment, issuerId, groupId ?? null]);
      const saved = stateSchema.nullable().safeParse(ctx.input.state);
      if (!saved.success || (saved.data && saved.data.identity !== identity)) {
        throw createApiServiceError(
          'Accredible credential checkpoint does not match the issuer and group.',
          { reason }
        );
      }
      const now = Date.now();
      if (saved.data === null)
        return { events: [], updatedState: { identity, checkpoint: now } };
      const { checkpoint, pending } = saved.data;
      // The API accepts date-only filters in an undocumented timezone. Scan one UTC day
      // at a time, padded by a day each side, and enforce the exact window locally.
      const midnight = Math.floor(checkpoint / DAY_MS) * DAY_MS;
      const nextDay = midnight + DAY_MS;
      const through = pending?.through ?? Math.min(nextDay, now - 5 * 60_000);
      if (pending && (through <= checkpoint || through > nextDay)) {
        throw createApiServiceError(
          'Accredible has an invalid saved credential scan window.',
          { reason }
        );
      }
      if (through <= checkpoint) return { events: [] };
      let next = pending?.cursor ?? null;
      const visited = new Set<string>();
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (let pageIndex = 0; pageIndex < PAGE_BUDGET; pageIndex++) {
        if (next !== null) visited.add(next);
        const page = pageSchema.safeParse(
          await client.searchCredentialChangesPage({
            groupId,
            fromDate: new Date(midnight - DAY_MS).toISOString().slice(0, 10),
            beforeDate: new Date(nextDay + DAY_MS).toISOString().slice(0, 10),
            cursor: next
          })
        );
        if (!page.success)
          throw createApiServiceError(
            'Accredible returned an invalid credential search page.',
            { reason }
          );
        for (const raw of page.data.credentials) {
          const parsed = rowSchema.safeParse(raw);
          const row = parsed.data;
          if (!row || row.issuer_id !== issuerId || (groupId && row.group.id !== groupId)) {
            ctx.warn('accredible_credential_row_skipped');
            continue;
          }
          const updated = Date.parse(row.updated_at);
          if (updated < checkpoint || updated >= through) continue;
          const eventId = JSON.stringify([environment, issuerId, row.id, row.updated_at]);
          events.push({
            idempotencyKey: eventId,
            payload: {
              eventId,
              environment,
              issuerId,
              credentialId: row.id,
              groupId: row.group.id,
              groupName: row.group.name ?? undefined,
              name: row.name ?? null,
              createdAt: row.created_at,
              updatedAt: row.updated_at,
              approved: row.approve
            }
          });
        }
        const previous = next;
        next = page.data.meta.cursor ?? null;
        if (
          !page.data.credentials.length ||
          (next === null &&
            (previous !== null || page.data.meta.count <= page.data.credentials.length))
        ) {
          return { events, updatedState: { identity, checkpoint: through } };
        }
        if (next === null || next === previous || visited.has(next)) {
          throw createApiServiceError(
            'Accredible did not return a usable continuation cursor.',
            { reason }
          );
        }
      }
      ctx.warn({
        message: 'Accredible credential search will resume from its saved cursor.',
        reason: 'accredible_credential_page_budget'
      });
      return {
        events,
        updatedState: { identity, checkpoint, pending: { through, cursor: next } }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      environment: ctx.auth.environment ?? 'production_us',
      issuerId: String((await new Client(ctx.auth).getIssuer()).id)
    }
  ])
  .build();

export const credentialChanged = SlateTrigger.create(spec, {
  key: 'credential_changed',
  name: 'Credential Changed',
  description: 'A new or edited credential becomes visible in an Accredible search.'
})
  .triggerGroup(credentialEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['issuerId', 'credentialId', 'groupId', 'approved'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({ type: 'credential.changed', id: ctx.input.eventId, output: ctx.input }))
  .build();
