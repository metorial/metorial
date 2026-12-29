import {
  buildDataverseApiBaseUrl,
  createDataverseHttpClient,
  dataverseValidationError,
  resolveDataverseNextLink
} from '@slates/microsoft-dataverse-recipes';
import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const tables = {
  accounts: { id: 'accountid', name: 'name' },
  contacts: { id: 'contactid', name: 'fullname' },
  opportunities: { id: 'opportunityid', name: 'name' }
} as const;
const selectionSchema = z.object({
  table: z
    .enum(['accounts', 'contacts', 'opportunities'])
    .describe('Dataverse table to watch. Enable Track changes on this table.')
});
const guid = z.guid().transform(value => value.toLowerCase());
const identitySchema = z.object({ OrganizationId: guid, UserId: guid });
const eventBase = z.object({
  organizationId: z.guid(),
  table: selectionSchema.shape.table,
  recordId: z.guid()
});
const changedSchema = eventBase.extend({
  change: z.literal('changed'),
  revision: z.string().min(1),
  name: z.string().nullable(),
  modifiedAt: z.iso.datetime({ offset: true }).nullable(),
  stateCode: z.number().int().nullable(),
  statusCode: z.number().int().nullable()
});
const deletedSchema = eventBase.extend({ change: z.literal('deleted') });
const eventSchema = z.discriminatedUnion('change', [changedSchema, deletedSchema]);
type Event = z.infer<typeof eventSchema>;
type Table = Event['table'];
const rowSchema = z.object({
  '@odata.etag': z.string().min(1),
  modifiedon: changedSchema.shape.modifiedAt.optional(),
  statecode: changedSchema.shape.stateCode.optional(),
  statuscode: changedSchema.shape.statusCode.optional()
});
const link = z.string().min(1).max(16_384);
const pageSchema = z.object({
  value: z.array(z.record(z.string(), z.unknown())),
  '@odata.nextLink': link.optional(),
  '@odata.deltaLink': link.optional()
});
const emptyDeltaSchema = z.strictObject({ value: z.tuple([]).optional() });
const stateSchema = z.object({
  version: z.literal(1),
  apiBase: z.string(),
  organizationId: z.guid(),
  userId: z.guid(),
  table: selectionSchema.shape.table,
  cursor: link,
  phase: z.enum(['baseline', 'pending', 'delta'])
});
const authMethods = ['oauth_common', 'oauth_organizations', 'microsoft_client_credentials'];
const pageSize = 250;
const maxPages = 4;
// ExpiredVersionStamp:
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes
const expiredCursorCode = '0x80044352';
// The HTTP client normalizes failures before the Dataverse error adapter sees them, so in
// production the OData error code is only on the wrapped error's upstream details.
const isExpiredCursor = (error: unknown) => {
  const failure = error as {
    data?: { upstreamCode?: unknown };
    parent?: { data?: { upstream?: { code?: unknown } } } | null;
  } | null;
  return [failure?.data?.upstreamCode, failure?.parent?.data?.upstream?.code].includes(
    expiredCursorCode
  );
};

const connection = (ctx: {
  auth: { dataverseToken?: string; dataverseInstanceUrl?: string };
  config: { dataverseApiVersion?: string };
}) => {
  const instanceUrl = ctx.auth.dataverseInstanceUrl;
  const token = ctx.auth.dataverseToken;
  const apiVersion = ctx.config.dataverseApiVersion;
  if (!instanceUrl || !token) {
    throw dataverseValidationError(
      'Connect to a Dataverse environment to watch table changes.'
    );
  }
  const apiBase = buildDataverseApiBaseUrl(instanceUrl, apiVersion);
  return { apiBase, http: createDataverseHttpClient({ instanceUrl, token, apiVersion }) };
};

const identify = async (http: ReturnType<typeof createDataverseHttpClient>) => {
  const { data } = await http.get('WhoAmI');
  const identity = parseWithServiceError(
    identitySchema,
    data,
    'Dataverse did not return a valid organization or user identity.'
  );
  return { organizationId: identity.OrganizationId, userId: identity.UserId };
};

const cursorPath = (cursor: string, apiBase: string, table: Table) => {
  const path = resolveDataverseNextLink(cursor, apiBase);
  if (!path.startsWith(`${table}?`)) {
    throw dataverseValidationError('Dataverse returned a cursor for a different table.');
  }
  return path;
};

const eventId = (event: Event) =>
  JSON.stringify([
    event.organizationId,
    event.table,
    event.recordId,
    event.change,
    event.change === 'changed' ? event.revision : null
  ]);

const toEvent = (
  row: Record<string, unknown>,
  organizationId: string,
  table: Table
): Event => {
  const error = 'Dataverse returned an invalid change tracking record.';
  if (row.reason === 'deleted') {
    const recordId = parseWithServiceError(guid, row.id, error);
    return { change: 'deleted', organizationId, table, recordId };
  }
  const data = parseWithServiceError(rowSchema, row, error);
  return {
    change: 'changed',
    organizationId,
    table,
    recordId: parseWithServiceError(guid, row[tables[table].id], error),
    revision: data['@odata.etag'],
    name: parseWithServiceError(z.string().nullish(), row[tables[table].name], error) ?? null,
    modifiedAt: data.modifiedon ?? null,
    stateCode: data.statecode ?? null,
    statusCode: data.statuscode ?? null
  };
};

export const dataverseChanges = triggerGroup(spec, {
  key: 'dataverse_changes',
  name: 'Dataverse Table Changes',
  description: 'Watch records added, modified, or deleted in a Dataverse table.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { table } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Dataverse table to watch.'
      );
      const { apiBase, http } = connection(ctx);
      const identity = await identify(http);
      const current = { version: 1 as const, apiBase, ...identity, table };
      const saved =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The Dataverse change checkpoint is invalid. Recreate the callback to start again.'
            );
      if (
        saved &&
        (saved.apiBase !== apiBase ||
          saved.table !== table ||
          saved.organizationId !== identity.organizationId ||
          saved.userId !== identity.userId)
      ) {
        throw dataverseValidationError(
          'The Dataverse change checkpoint belongs to a different connection or table.'
        );
      }

      let resumed = saved;
      let baseline = !resumed || resumed.phase === 'baseline';
      const { id, name } = tables[table];
      const initialPath = `${table}?$select=${id},${name},modifiedon,statecode,statuscode`;
      let path = resumed ? cursorPath(resumed.cursor, apiBase, table) : initialPath;
      const seen = new Set([path]);
      const events = new Map<string, { payload: Event; idempotencyKey: string }>();

      for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
        let data: unknown;
        try {
          ({ data } = await http.get(path, {
            headers: {
              Prefer: `odata.maxpagesize=${pageSize}${path === initialPath ? ',odata.track-changes' : ''}`
            }
          }));
        } catch (error) {
          if (!resumed || !isExpiredCursor(error)) throw error;
          // Changes since the expired cursor cannot be read, so record a new baseline.
          ctx.warn('dynamics_365_change_cursor_expired');
          resumed = null;
          baseline = true;
          path = initialPath;
          seen.add(path);
          pageNumber = -1;
          continue;
        }
        // Microsoft documents an empty JSON delta response when nothing has changed.
        // Only accept it on a completed delta cursor, and keep the last checkpoint.
        if (
          resumed?.phase === 'delta' &&
          pageNumber === 0 &&
          emptyDeltaSchema.safeParse(data).success
        ) {
          return { events: [] };
        }
        const page = parseWithServiceError(
          pageSchema,
          data,
          'Dataverse returned an invalid change tracking page.'
        );
        if (!baseline) {
          for (const row of page.value) {
            const payload = toEvent(row, identity.organizationId, table);
            const idempotencyKey = eventId(payload);
            events.set(idempotencyKey, { payload, idempotencyKey });
          }
        }
        const next = page['@odata.nextLink'];
        const delta = page['@odata.deltaLink'];
        if (next && !delta) {
          path = cursorPath(next, apiBase, table);
          if (seen.has(path)) {
            throw dataverseValidationError('Dataverse repeated a change tracking page.');
          }
          seen.add(path);
          if (pageNumber + 1 === maxPages) {
            return {
              events: [...events.values()],
              updatedState: {
                ...current,
                cursor: next,
                phase: baseline ? 'baseline' : 'pending'
              }
            };
          }
        } else if (delta && !next) {
          cursorPath(delta, apiBase, table);
          return {
            events: [...events.values()],
            updatedState: { ...current, cursor: delta, phase: 'delta' }
          };
        } else {
          throw dataverseValidationError(
            'Dataverse did not return a usable change cursor. Confirm Track changes is enabled on the table.'
          );
        }
      }
      throw dataverseValidationError('Dataverse did not complete change tracking.');
    }
  })
  .routingMatchers(async ctx => [await identify(connection(ctx).http)])
  .build();

export const dataverseRecordChanged = SlateTrigger.create(spec, {
  key: 'dataverse_record_changed',
  name: 'Dataverse Record Changed',
  description: 'Reports the latest revision of a new or edited Dataverse record.'
})
  .triggerGroup(dataverseChanges)
  .authMethods(authMethods)
  .input(changedSchema)
  .output(changedSchema)
  .eventAttributes(['organizationId', 'table', 'recordId', 'stateCode', 'statusCode'])
  .matches(input => changedSchema.safeParse(input).success)
  .map(async ({ input }) => ({
    type: 'dataverse.record.changed',
    id: eventId(input),
    output: input
  }))
  .build();

export const dataverseRecordDeleted = SlateTrigger.create(spec, {
  key: 'dataverse_record_deleted',
  name: 'Dataverse Record Deleted',
  description: 'Reports the identifier of a deleted Dataverse record.'
})
  .triggerGroup(dataverseChanges)
  .authMethods(authMethods)
  .input(deletedSchema)
  .output(deletedSchema)
  .eventAttributes(['organizationId', 'table', 'recordId'])
  .matches(input => deletedSchema.safeParse(input).success)
  .map(async ({ input }) => ({
    type: 'dataverse.record.deleted',
    id: eventId(input),
    output: input
  }))
  .build();
