import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const maxPages = 20;
const id = z.coerce.number().int().positive();
const text = z.union([z.string(), z.number()]).nullish().catch(null);
const stateSchema = z.object({
  lastId: z.number().int().nonnegative(),
  resume: z.object({ page: z.string(), top: z.number() }).optional()
});
const pageSchema = z.object({
  message: z.array(z.record(z.string(), z.unknown())),
  next_page: z.string().nullish()
});
const value = (input: unknown) => {
  const parsed = text.parse(input);
  return parsed === null || parsed === undefined || parsed === '' ? null : String(parsed);
};

const newRecords = <Shape extends z.ZodRawShape>(d: {
  groupKey: string;
  groupName: string;
  key: string;
  name: string;
  type: string;
  model: string;
  idColumn: string;
  outputSchema: z.ZodObject<Shape>;
  toOutput: (row: Record<string, unknown>) => Record<string, string | null>;
}) => {
  const eventSchema = z.object({
    id: z.string(),
    record: z.record(z.string(), z.string().nullable())
  });

  const group = triggerGroup(spec, { key: d.groupKey, name: d.groupName, eventSchema })
    .routingMatchers(async ({ auth, config }) => [
      { site: config.websiteDomain, credential: seenEntryKey(auth.token) }
    ])
    .polling({
      intervalSeconds: 900,
      pollEvents: async ctx => {
        const state =
          ctx.input.state == null
            ? null
            : parseWithServiceError(
                stateSchema,
                ctx.input.state,
                'The saved Brilliant Directories checkpoint is invalid.'
              );
        const client = new Client({
          token: ctx.auth.token,
          websiteDomain: ctx.config.websiteDomain
        });
        const list = async (limit: number, page?: string) => {
          const params = new URLSearchParams({
            order_column: d.idColumn,
            order_type: 'DESC',
            limit: String(limit)
          });
          if (page) params.set('page', page);
          return parseWithServiceError(
            pageSchema,
            await client.listRecords(d.model, params),
            'Brilliant Directories returned an invalid list page.'
          );
        };

        if (!state) {
          const newest = id.safeParse((await list(1)).message[0]?.[d.idColumn]);
          return { events: [], updatedState: { lastId: newest.success ? newest.data : 0 } };
        }

        const events: { idempotencyKey: string; payload: z.infer<typeof eventSchema> }[] = [];
        let page = state.resume?.page;
        let top = state.resume?.top ?? state.lastId;
        for (let count = 0; count < maxPages; count++) {
          const result = await list(100, page);
          let reachedKnown = false;
          for (const row of result.message) {
            const parsed = id.safeParse(row[d.idColumn]);
            if (!parsed.success) continue;
            if (parsed.data <= state.lastId) {
              reachedKnown = true;
              continue;
            }
            top = Math.max(top, parsed.data);
            events.push({
              idempotencyKey: `${d.type}:${parsed.data}`,
              payload: { id: String(parsed.data), record: d.toOutput(row) }
            });
          }
          if (reachedKnown || !result.next_page) {
            return { events, updatedState: { lastId: top } };
          }
          page = result.next_page;
        }
        return {
          events,
          updatedState: { lastId: state.lastId, resume: { page: page as string, top } }
        };
      }
    })
    .build();

  const trigger = SlateTrigger.create(spec, { key: d.key, name: d.name })
    .triggerGroup(group)
    .input(eventSchema)
    .output(d.outputSchema)
    .matches(payload => eventSchema.safeParse(payload).success)
    .map(async ({ input }) => ({
      type: d.type,
      id: input.id,
      output: d.outputSchema.parse(input.record)
    }))
    .build();

  return { group, trigger };
};

const field = z.string().nullable();

export const leads = newRecords({
  groupKey: 'lead_events',
  groupName: 'Lead Events',
  key: 'lead_created',
  name: 'Lead Created',
  type: 'lead.created',
  model: 'leads',
  idColumn: 'lead_id',
  outputSchema: z.object({
    leadId: field,
    name: field,
    email: field,
    phone: field,
    message: field,
    location: field,
    status: field,
    formName: field,
    createdAt: field
  }),
  toOutput: row => ({
    leadId: value(row.lead_id),
    name: value(row.lead_name),
    email: value(row.lead_email),
    phone: value(row.lead_phone),
    message: value(row.lead_message),
    location: value(row.lead_location),
    status: value(row.status),
    formName: value(row.formname),
    createdAt: value(row.date_added)
  })
});

export const members = newRecords({
  groupKey: 'member_events',
  groupName: 'Member Events',
  key: 'member_created',
  name: 'Member Created',
  type: 'member.created',
  model: 'user',
  idColumn: 'user_id',
  outputSchema: z.object({
    userId: field,
    email: field,
    firstName: field,
    lastName: field,
    company: field,
    phone: field,
    subscriptionId: field,
    signupDate: field
  }),
  toOutput: row => ({
    userId: value(row.user_id),
    email: value(row.email),
    firstName: value(row.first_name),
    lastName: value(row.last_name),
    company: value(row.company),
    phone: value(row.phone_number),
    subscriptionId: value(row.subscription_id),
    signupDate: value(row.signup_date)
  })
});
