import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const minute = 60_000;
// TextIt limits hourly API calls; busier windows continue on the next poll.
const requestBudget = 500;
const text = z.string().nullish();
const ref = z.looseObject({ uuid: z.string(), name: text });
const messageRow = z.looseObject({
  uuid: z.string(),
  direction: z.string(),
  created_on: z.string(),
  contact: ref.nullish(),
  channel: ref.nullish(),
  urn: text,
  text
});
const runRow = z.looseObject({
  uuid: z.string(),
  modified_on: z.string(),
  exit_type: text,
  exited_on: text,
  flow: ref.nullish(),
  contact: ref.nullish(),
  values: z.record(z.string(), z.unknown()).nullish()
});
const contactRow = z.looseObject({
  uuid: z.string(),
  created_on: z.string(),
  modified_on: z.string(),
  name: text,
  urns: z.array(z.string()).nullish(),
  language: text
});
const eventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), record: messageRow }),
  z.object({ kind: z.literal('run'), record: runRow }),
  z.object({ kind: z.literal('contact'), record: contactRow })
]);
type Event = z.infer<typeof eventSchema>;
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()])),
  resume: z
    .object({ through: z.number(), source: z.number(), cursor: z.string().optional() })
    .optional()
});

const sources = [
  {
    path: '/messages.json',
    toEvent: (row: unknown, from: number) => {
      const record = parseWithServiceError(messageRow, row, 'Invalid TextIt message.');
      if (record.direction !== 'in' && record.direction !== 'incoming') return null;
      const at = Date.parse(record.created_on);
      return at < from ? null : { at, event: { kind: 'message' as const, record } };
    }
  },
  {
    path: '/runs.json',
    toEvent: (row: unknown, from: number) => {
      const record = parseWithServiceError(runRow, row, 'Invalid TextIt flow run.');
      if (record.exit_type !== 'completed') return null;
      const at = Date.parse(record.exited_on ?? record.modified_on);
      return at < from ? null : { at, event: { kind: 'run' as const, record } };
    }
  },
  {
    path: '/contacts.json',
    toEvent: (row: unknown, from: number) => {
      const record = parseWithServiceError(contactRow, row, 'Invalid TextIt contact.');
      const at = Date.parse(record.created_on);
      return at < from ? null : { at, event: { kind: 'contact' as const, record } };
    }
  }
] as const;

export const workspaceActivity = triggerGroup(spec, {
  key: 'workspace_activity',
  name: 'Workspace Activity',
  description: 'Watch for incoming messages, completed flow runs, and new contacts.',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(stateSchema, ctx.input.state, 'Invalid TextIt poll state.');
      const ready = Date.now() - minute;
      if (!state) return { events: [], updatedState: { through: ready, seen: [] } };
      const through = state.resume?.through ?? Math.min(ready, state.through + 60 * minute);
      const from = state.through - 10 * minute;
      const client = new Client(ctx.auth.token);
      const seen = new Map(state.seen);
      const events: { payload: Event; idempotencyKey: string }[] = [];

      let requests = 0;
      let resume: z.infer<typeof stateSchema>['resume'];
      for (const [index, source] of sources.entries()) {
        if (resume || index < (state.resume?.source ?? 0)) continue;
        let cursor = index === state.resume?.source ? state.resume.cursor : undefined;
        do {
          if (requests >= requestBudget) {
            resume = { through, source: index, cursor };
            ctx.warn('textit_activity_continues_next_poll');
            break;
          }
          requests++;
          const page = await client.listEventRows(source.path, {
            after: new Date(from).toISOString(),
            // Contacts are filtered by modification time but emitted by creation time.
            before:
              source.path === '/contacts.json' ? undefined : new Date(through).toISOString(),
            cursor
          });
          for (const row of page.results) {
            const found = source.toEvent(row, from);
            if (!found) continue;
            const key = `${found.event.kind}:${found.event.record.uuid}`;
            if (seen.has(key)) continue;
            seen.set(key, found.at);
            events.push({ payload: found.event, idempotencyKey: key });
          }
          cursor = client.nextCursor(page) ?? undefined;
        } while (cursor);
      }

      return {
        events: events.reverse(),
        // The window only advances once all three lists have been read.
        updatedState: resume
          ? { through: state.through, seen: [...seen], resume }
          : { through, seen: [...seen].filter(([, at]) => at >= through - 10 * minute) }
      };
    }
  })
  .build();

const contactOutput = z.object({
  contactUuid: z.string().nullable(),
  contactName: z.string().nullable()
});

export const messageReceived = SlateTrigger.create(spec, {
  key: 'message_received',
  name: 'Message Received',
  description: 'Runs when a contact sends a message to the workspace.'
})
  .triggerGroup(workspaceActivity)
  .input(z.object({ kind: z.literal('message'), record: messageRow }))
  .output(
    contactOutput.extend({
      messageUuid: z.string(),
      urn: z.string().nullable(),
      text: z.string().nullable(),
      channelUuid: z.string().nullable(),
      createdOn: z.string()
    })
  )
  .eventAttributes(['contactUuid', 'channelUuid'])
  .matches(value => eventSchema.safeParse(value).data?.kind === 'message')
  .map(async ({ input }) => ({
    type: 'message.received',
    id: input.record.uuid,
    output: {
      messageUuid: input.record.uuid,
      contactUuid: input.record.contact?.uuid ?? null,
      contactName: input.record.contact?.name ?? null,
      urn: input.record.urn ?? null,
      text: input.record.text ?? null,
      channelUuid: input.record.channel?.uuid ?? null,
      createdOn: input.record.created_on
    }
  }))
  .build();

export const flowRunCompleted = SlateTrigger.create(spec, {
  key: 'flow_run_completed',
  name: 'Flow Run Completed',
  description: 'Runs when a contact completes a flow.'
})
  .triggerGroup(workspaceActivity)
  .input(z.object({ kind: z.literal('run'), record: runRow }))
  .output(
    contactOutput.extend({
      runUuid: z.string(),
      flowUuid: z.string().nullable(),
      flowName: z.string().nullable(),
      results: z.record(z.string(), z.unknown()),
      exitedOn: z.string().nullable()
    })
  )
  .eventAttributes(['flowUuid', 'contactUuid'])
  .matches(value => eventSchema.safeParse(value).data?.kind === 'run')
  .map(async ({ input }) => ({
    type: 'flow_run.completed',
    id: input.record.uuid,
    output: {
      runUuid: input.record.uuid,
      flowUuid: input.record.flow?.uuid ?? null,
      flowName: input.record.flow?.name ?? null,
      contactUuid: input.record.contact?.uuid ?? null,
      contactName: input.record.contact?.name ?? null,
      results: input.record.values ?? {},
      exitedOn: input.record.exited_on ?? null
    }
  }))
  .build();

export const contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created',
  description: 'Runs when a new contact is added to the workspace.'
})
  .triggerGroup(workspaceActivity)
  .input(z.object({ kind: z.literal('contact'), record: contactRow }))
  .output(
    contactOutput.extend({
      urns: z.array(z.string()),
      language: z.string().nullable(),
      createdOn: z.string()
    })
  )
  .eventAttributes(['contactUuid'])
  .matches(value => eventSchema.safeParse(value).data?.kind === 'contact')
  .map(async ({ input }) => ({
    type: 'contact.created',
    id: input.record.uuid,
    output: {
      contactUuid: input.record.uuid,
      contactName: input.record.name ?? null,
      urns: input.record.urns ?? [],
      language: input.record.language ?? null,
      createdOn: input.record.created_on
    }
  }))
  .build();
