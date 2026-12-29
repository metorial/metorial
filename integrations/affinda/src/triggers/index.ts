import { createHash } from 'node:crypto';
import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { affindaServiceError } from '../lib/errors';
import { spec } from '../spec';

const pageSize = 100;
const pageBudget = 4;
const intervalSeconds = 900;
const regionSchema = z.enum(['global', 'us', 'eu']);
const workspaceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const identifier = z.string().min(1).max(256);
const timestamp = z.iso.datetime({ offset: true });
const epoch = z.number().int().nonnegative();
const identitySchema = z.object({
  region: regionSchema,
  organizationIdentifier: identifier,
  workspaceIdentifier: workspaceId
});
const selectionSchema = z.object({
  workspaceIdentifier: workspaceId.describe('Workspace ID from List Workspaces.')
});
const checkpointSchema = identitySchema
  .extend({
    from: epoch,
    sweep: z
      .object({
        to: epoch,
        cursor: z
          .object({ offset: z.number().int().positive(), anchor: identifier })
          .optional()
      })
      .optional()
  })
  .refine(state => !state.sweep || state.sweep.to > state.from);
// https://docs.affinda.com/api-reference/documents/get-list-of-all-documents
const pageSchema = z.object({
  // Nullable and not listed as required: an absent link also ends the list.
  next: z.string().min(1).nullish(),
  results: z
    .array(
      z.object({
        meta: z.object({
          identifier,
          createdDt: timestamp,
          fileName: z.string().nullish(),
          workspace: z.object({ identifier: workspaceId })
        })
      })
    )
    .max(pageSize)
});
const workspaceSchema = z.object({
  identifier: workspaceId,
  organization: z.object({ identifier })
});
const eventSchema = identitySchema.extend({
  documentIdentifier: identifier,
  createdAt: timestamp,
  fileName: z.string().optional()
});
type DocumentCreated = z.infer<typeof eventSchema>;
const eventId = (event: DocumentCreated) =>
  JSON.stringify([
    'affinda.document.created',
    event.region,
    event.organizationIdentifier,
    event.workspaceIdentifier,
    event.documentIdentifier,
    event.createdAt
  ]);
const workspaceIdentity = async (
  client: Client,
  region: z.infer<typeof regionSchema>,
  selected: string
) => {
  // https://docs.affinda.com/api-reference/workspaces/get-specific-workspace
  const workspace = workspaceSchema.safeParse(await client.getWorkspace(selected));
  if (!workspace.success || workspace.data.identifier !== selected) {
    throw affindaServiceError('Affinda returned a different or invalid workspace identity.');
  }
  return {
    region,
    workspaceIdentifier: selected,
    organizationIdentifier: workspace.data.organization.identifier
  };
};

export const documentEvents = triggerGroup(spec, {
  key: 'document_events',
  name: 'Document Events',
  description: 'Watch for new documents in a selected Affinda workspace.',
  eventSchema,
  selectionSchema
})
  // The matcher handler has connection credentials but no selection. The poll
  // additionally checks the selected workspace and organization before reading events.
  .routingMatchers(async ({ auth, config }) => [
    {
      region: config.region,
      credential: createHash('sha256').update(auth.token).digest('hex')
    }
  ])
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      const { state, selection } = ctx.input;
      const chosen = selectionSchema.safeParse(selection);
      if (!chosen.success) throw affindaServiceError('Select an Affinda workspace to watch.');
      const region = ctx.config.region;
      const client = new Client({ token: ctx.auth.token, region });
      const identity = await workspaceIdentity(
        client,
        region,
        chosen.data.workspaceIdentifier
      );
      const now = Date.now();
      if (state == null) return { events: [], updatedState: { ...identity, from: now } };

      const saved = checkpointSchema.safeParse(state);
      if (
        !saved.success ||
        saved.data.region !== identity.region ||
        saved.data.organizationIdentifier !== identity.organizationIdentifier ||
        saved.data.workspaceIdentifier !== identity.workspaceIdentifier
      ) {
        throw affindaServiceError(
          'The saved document checkpoint does not match this workspace.'
        );
      }

      const { from, sweep } = saved.data;
      // Allow recent documents time to become visible in the list before closing a window.
      const to = sweep?.to ?? now - intervalSeconds * 1000;
      if (to <= from) return { events: [] };
      let cursor = sweep?.cursor;
      const events: { idempotencyKey: string; payload: DocumentCreated }[] = [];
      for (let pageNumber = 0; pageNumber < pageBudget; pageNumber++) {
        const offset = cursor?.offset ?? 0;
        const page = pageSchema.safeParse(
          await client.listDocuments({
            workspace: identity.workspaceIdentifier,
            ordering: ['-created_dt', 'identifier'],
            limit: pageSize,
            offset,
            includeData: false
          })
        );
        if (!page.success)
          throw affindaServiceError('Affinda returned an invalid documents page.');
        const { results, next } = page.data;
        let previousTime = Number.POSITIVE_INFINITY;
        const identifiers = new Set<string>();
        for (const { meta } of results) {
          const created = Date.parse(meta.createdDt);
          if (
            meta.workspace.identifier !== identity.workspaceIdentifier ||
            identifiers.has(meta.identifier) ||
            !Number.isFinite(created) ||
            created > previousTime
          ) {
            throw affindaServiceError(
              'Affinda returned out-of-order or mismatched documents.'
            );
          }
          previousTime = created;
          identifiers.add(meta.identifier);
        }

        // The overlapping row is the last document read, and newer documents only push it
        // down the page. If it is gone, restart the window rather than skip unread records.
        const read = cursor
          ? results.findIndex(({ meta }) => meta.identifier === cursor?.anchor) + 1
          : 0;
        if (cursor && read === 0) {
          ctx.warn('affinda_document_poll_offset_shifted');
          return { events, updatedState: { ...identity, from, sweep: { to } } };
        }

        for (const { meta } of results.slice(read)) {
          const created = Date.parse(meta.createdDt);
          if (created < from) {
            return { events, updatedState: { ...identity, from: to } };
          }
          if (created >= to) continue;
          const payload = {
            ...identity,
            documentIdentifier: meta.identifier,
            createdAt: meta.createdDt,
            fileName: meta.fileName ?? undefined
          };
          events.push({ payload, idempotencyKey: eventId(payload) });
        }

        if (!next) return { events, updatedState: { ...identity, from: to } };
        const last = results.at(-1);
        if (!last || results.length < 2) {
          throw affindaServiceError('Affinda returned a non-advancing documents page.');
        }
        cursor = { offset: offset + results.length - 1, anchor: last.meta.identifier };
      }
      ctx.warn('affinda_document_poll_continuation');
      return { events, updatedState: { ...identity, from, sweep: { to, cursor } } };
    }
  })
  .build();

export const documentCreated = SlateTrigger.create(spec, {
  key: 'document_created',
  name: 'Document Created',
  description: 'A new document was created in the selected Affinda workspace.'
})
  .triggerGroup(documentEvents)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['documentIdentifier', 'workspaceIdentifier'])
  .matches(value => eventSchema.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'document.created',
    id: eventId(input),
    output: input
  }))
  .build();
