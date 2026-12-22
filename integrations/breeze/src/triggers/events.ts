import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const logActions = ['person_created', 'contribution_added'] as const;
const logLimit = 3000;
const formsPerPoll = 15;
const day = 24 * 60 * 60_000;

const id = z.coerce.number().int().nonnegative();
const logSchema = z.array(
  z.object({
    id,
    user_id: z.coerce.string().nullish(),
    object_json: z.unknown(),
    created_on: z.string().nullish()
  })
);
const formSchema = z.array(z.object({ id, name: z.string().nullish() }));
const entrySchema = z.array(
  z.object({
    id,
    person_id: z.coerce.string().nullish(),
    created_on: z.string().nullish(),
    response: z.unknown()
  })
);
const stateSchema = z.object({
  polledAt: z.number(),
  logs: z.record(z.string(), z.number()),
  forms: z.record(z.string(), z.number()),
  newestFormId: z.number(),
  nextForm: z.number()
});

const eventSchema = z.object({
  kind: z.enum([...logActions, 'form_entry']),
  id: z.number(),
  createdAt: z.string().nullable(),
  userId: z.string().nullable(),
  personId: z.string().nullable(),
  details: z.unknown(),
  formId: z.string().nullable(),
  formName: z.string().nullable()
});
type Event = z.infer<typeof eventSchema>;

const decode = (value: unknown) => {
  if (typeof value !== 'string') return value ?? null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

export const activityEvents = triggerGroup(spec, {
  key: 'activity_events',
  name: 'Church Activity Events',
  eventSchema
})
  .routingMatchers(async ctx => [
    { connection: seenEntryKey(`${ctx.config.subdomain}:${ctx.config.teamId ?? ''}`) }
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
              'The saved Breeze checkpoint is invalid.'
            );
      const client = createClient(ctx);
      const polledAt = Date.now();
      const start = new Date((state?.polledAt ?? polledAt) - 2 * day)
        .toISOString()
        .slice(0, 10);
      const events: { payload: Event; idempotencyKey: string }[] = [];
      const push = (payload: Event) =>
        events.push({ payload, idempotencyKey: `breeze:${payload.kind}:${payload.id}` });

      const logs: Record<string, number> = {};
      for (const action of logActions) {
        const rows = parseWithServiceError(
          logSchema,
          await client.listAccountLog({ action, start, limit: logLimit }),
          'Breeze returned an invalid account log.'
        ).sort((a, b) => a.id - b.id);
        if (rows.length >= logLimit) ctx.warn('breeze_account_log_limit_reached');
        const last = state?.logs[action] ?? 0;
        logs[action] = Math.max(last, rows.at(-1)?.id ?? 0);
        if (!state) continue;
        for (const row of rows) {
          if (row.id <= last) continue;
          const details = decode(row.object_json);
          push({
            kind: action,
            id: row.id,
            createdAt: row.created_on ?? null,
            userId: row.user_id ?? null,
            personId:
              action === 'person_created' && /^\d+$/.test(String(details))
                ? String(details)
                : null,
            details,
            formId: null,
            formName: null
          });
        }
      }

      const forms = parseWithServiceError(
        formSchema,
        await client.listForms(),
        'Breeze returned an invalid form list.'
      ).sort((a, b) => a.id - b.id);
      // Fixed at setup: a newer form may wait several checks for its turn in the rotation.
      const newestFormId = state?.newestFormId ?? forms.at(-1)?.id ?? 0;
      const offset = forms.length ? (state?.nextForm ?? 0) % forms.length : 0;
      const selected = [...forms.slice(offset), ...forms.slice(0, offset)].slice(
        0,
        formsPerPoll
      );
      const seenForms = { ...state?.forms };

      for (const form of selected) {
        const entries = parseWithServiceError(
          entrySchema,
          await client.listFormEntries(String(form.id), true),
          'Breeze returned an invalid form entry list.'
        ).sort((a, b) => a.id - b.id);
        // Forms created after setup start from zero so their first entries are delivered.
        const last =
          seenForms[form.id] ?? (state && form.id > state.newestFormId ? 0 : undefined);
        seenForms[form.id] = Math.max(last ?? 0, entries.at(-1)?.id ?? 0);
        if (last === undefined) continue;
        for (const entry of entries) {
          if (entry.id <= last) continue;
          push({
            kind: 'form_entry',
            id: entry.id,
            createdAt: entry.created_on ?? null,
            userId: null,
            personId: entry.person_id ?? null,
            details: entry.response ?? null,
            formId: String(form.id),
            formName: form.name ?? null
          });
        }
      }

      return {
        events,
        updatedState: {
          polledAt,
          logs,
          forms: seenForms,
          newestFormId,
          nextForm: offset + selected.length
        }
      };
    }
  })
  .build();

export const personCreated = SlateTrigger.create(spec, {
  key: 'person_created',
  name: 'Person Created'
})
  .triggerGroup(activityEvents)
  .input(eventSchema)
  .output(
    z.object({
      personId: z.string().nullable(),
      userId: z.string().nullable().describe('User who added the person'),
      createdAt: z.string().nullable()
    })
  )
  .eventAttributes(['personId'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'person_created')
  .map(async ({ input }) => ({
    type: 'person.created',
    id: String(input.id),
    output: { personId: input.personId, userId: input.userId, createdAt: input.createdAt }
  }))
  .build();

export const contributionAdded = SlateTrigger.create(spec, {
  key: 'contribution_added',
  name: 'Contribution Added'
})
  .triggerGroup(activityEvents)
  .input(eventSchema)
  .output(
    z.object({
      logId: z.number(),
      userId: z.string().nullable().describe('User who recorded the contribution'),
      createdAt: z.string().nullable(),
      contribution: z.unknown().describe('Contribution reference recorded in the account log')
    })
  )
  .eventAttributes(['userId'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'contribution_added')
  .map(async ({ input }) => ({
    type: 'contribution.added',
    id: String(input.id),
    output: {
      logId: input.id,
      userId: input.userId,
      createdAt: input.createdAt,
      contribution: input.details
    }
  }))
  .build();

export const formEntrySubmitted = SlateTrigger.create(spec, {
  key: 'form_entry_submitted',
  name: 'Form Entry Submitted'
})
  .triggerGroup(activityEvents)
  .input(eventSchema)
  .output(
    z.object({
      entryId: z.string(),
      formId: z.string(),
      formName: z.string().nullable(),
      personId: z.string().nullable(),
      createdAt: z.string().nullable(),
      responses: z.unknown().describe('Answers keyed by form field ID')
    })
  )
  .eventAttributes(['formId', 'personId'])
  .matches(payload => eventSchema.safeParse(payload).data?.kind === 'form_entry')
  .map(async ({ input }) => ({
    type: 'form_entry.submitted',
    id: String(input.id),
    output: {
      entryId: String(input.id),
      formId: input.formId ?? '',
      formName: input.formName,
      personId: input.personId,
      createdAt: input.createdAt,
      responses: input.details
    }
  }))
  .build();
