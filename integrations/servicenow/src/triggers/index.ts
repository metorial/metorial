import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { servicenowServiceError } from '../lib/errors';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

// The relative filter moves with the clock, so rows can shift between pages. A large page
// keeps a normal check to one request.
const pageSize = 1000;
const time = z.number().int().nonnegative().max(253_402_300_799_000);
const databaseTimestamp = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
const sysId = z.string().regex(/^[a-f0-9]{32}$/);
const instance = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const rows = z
  .array(
    z.object({
      sys_created_on: databaseTimestamp,
      sys_id: sysId,
      number: z.string().optional(),
      short_description: z.string().optional()
    })
  )
  .max(pageSize);
const payload = z.object({
  instance,
  incidentId: sysId,
  createdAt: z.string().datetime(),
  number: z.string().optional(),
  shortDescription: z.string().optional()
});
const checkpoint = z
  .object({
    instance,
    from: time,
    pending: z.object({ until: time, offset: z.number().int().nonnegative() }).optional()
  })
  .refine(value => !value.pending || value.pending.until > value.from);
const incidentId = (row: z.infer<typeof payload>) => `${row.instance}:${row.incidentId}`;

// https://www.servicenow.com/docs/r/api-reference/rest-apis/c_TableAPI.html
export const incidentEvents = triggerGroup(spec, {
  key: 'incident_events',
  name: 'Incident Events',
  eventSchema: payload
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const instanceName = parseWithServiceError(
        instance,
        ctx.auth.instanceName?.toLowerCase(),
        'Could not verify the connected ServiceNow instance.'
      );
      if (ctx.input.state == null) {
        return {
          events: [],
          updatedState: { instance: instanceName, from: Math.ceil(Date.now() / 1000) * 1000 }
        };
      }
      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid ServiceNow incident checkpoint.'
      );
      if (saved.instance !== instanceName)
        throw servicenowServiceError(
          'Incident checkpoint belongs to a different ServiceNow instance.'
        );
      const until =
        saved.pending?.until ??
        Math.min(Math.floor((Date.now() - 120_000) / 1000) * 1000, saved.from + 6 * 3600_000);
      if (until <= saved.from) return { events: [] };
      const client = createClient(ctx.auth, ctx.config);
      // Date literals in an encoded query are read in the user's time zone, so
      // bound the query by age instead and apply the exact window here.
      const minutes = Math.ceil((Date.now() - saved.from) / 60_000) + 2;
      const query = `sys_created_onRELATIVEGE@minute@ago@${minutes}^ORDERBYsys_created_on^ORDERBYsys_id`;
      let offset = saved.pending?.offset ?? 0;
      let last = saved.from;
      const events: { payload: z.infer<typeof payload>; idempotencyKey: string }[] = [];
      const done = { events, updatedState: { instance: instanceName, from: until } };

      for (let i = 0; i < 5; i++) {
        const result = await client.listIncidentCreationPage(query, offset, pageSize);
        const records = parseWithServiceError(
          rows,
          result.records,
          'Invalid ServiceNow incident page; check access to sys_id and sys_created_on.'
        );
        for (const row of records) {
          const at = Date.parse(`${row.sys_created_on.replace(' ', 'T')}Z`);
          if (!Number.isFinite(at)) {
            throw servicenowServiceError(
              'ServiceNow returned an invalid incident creation date.'
            );
          }
          if (at >= until) return done;
          if (at < saved.from) continue;
          const data = {
            instance: instanceName,
            incidentId: row.sys_id,
            createdAt: new Date(at).toISOString(),
            number: row.number,
            shortDescription: row.short_description
          };
          events.push({ payload: data, idempotencyKey: incidentId(data) });
          last = at;
        }
        if (!result.hasNext) return done;
        // ServiceNow applies the limit before ACLs, so hidden rows still count.
        offset += pageSize;
      }
      // Resume at the last creation second (repeats share a key); keep the offset
      // only when these pages did not get past the current position.
      return {
        events,
        updatedState: {
          instance: instanceName,
          from: last,
          pending: { until, offset: last > saved.from ? 0 : offset }
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      instance: parseWithServiceError(
        instance,
        ctx.auth.instanceName?.toLowerCase(),
        'Could not verify the connected ServiceNow instance.'
      )
    }
  ])
  .build();

export const incidentCreated = SlateTrigger.create(spec, {
  key: 'incident_created',
  name: 'Incident Created'
})
  .triggerGroup(incidentEvents)
  .input(payload)
  .output(payload)
  .eventAttributes(['instance', 'incidentId', 'number'])
  .matches(value => payload.safeParse(value).success)
  .map(async ({ input }) => ({
    type: 'incident.created',
    id: incidentId(input),
    output: input
  }))
  .build();
