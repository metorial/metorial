import { assertNewPageToken, parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { type TaskEventFilters, TaskRouterClient } from '../lib/taskrouter-client';
import { fail } from '../lib/validation';
import { spec } from '../spec';

const types = ['task.created', 'task.completed'] as const;
const accountSid = z.string().regex(/^AC[0-9a-fA-F]{32}$/);
const workspaceSid = z.string().regex(/^WS[0-9a-fA-F]{32}$/);
const taskSid = z.string().regex(/^WT[0-9a-fA-F]{32}$/);
const eventSid = z.string().regex(/^EV[0-9a-fA-F]{32}$/);
const date = z.iso.datetime({ offset: true });
const selection = z.object({
  workspaceSid: workspaceSid.describe(
    'TaskRouter workspace SID. Use list_workspaces to find it.'
  )
});
const identity = z.object({ accountSid });
const second = 1000;
const hour = 3600 * second;
const checkpoint = identity.extend({
  workspaceSid,
  nextStart: z.number().int().nonnegative().multipleOf(second),
  sliceMs: z.number().int().min(second).max(hour).multipleOf(second).optional()
});
const nativeData = z
  .object({
    // An empty or unexpected reference must not stall the window.
    task_queue_sid: z
      .string()
      .regex(/^WQ[0-9a-fA-F]{32}$/)
      .nullish()
      .catch(undefined),
    workflow_sid: z
      .string()
      .regex(/^WW[0-9a-fA-F]{32}$/)
      .nullish()
      .catch(undefined)
  })
  .passthrough();
const nativeEvent = z.object({
  account_sid: accountSid,
  workspace_sid: workspaceSid,
  resource_sid: taskSid,
  sid: eventSid,
  event_type: z.enum(types),
  event_date: date,
  event_data: nativeData.nullish()
});
const page = z.object({
  events: z.array(nativeEvent),
  meta: z.object({
    next_page_url: z.string().min(1).nullable(),
    page_size: z.number().int().min(1).max(1000)
  })
});
const data = z.object({
  account_sid: accountSid,
  timestamp: date,
  payload: nativeData.extend({ workspace_sid: workspaceSid, task_sid: taskSid })
});
const output = z.object({
  taskSid,
  workspaceSid,
  taskQueueSid: nativeData.shape.task_queue_sid,
  workflowSid: nativeData.shape.workflow_sid,
  timestamp: date,
  data
});
const eventSchema = output.extend({ eventSid, type: z.enum(types) });
type Event = z.infer<typeof eventSchema>;
const day = 86_400_000;
const settleMs = 120_000;
const maxRequests = 32;
const pageSize = 1000;
const origin = 'https://taskrouter.twilio.com';

function continuation(raw: string, workspace: string, filters: TaskEventFilters) {
  const next = URL.parse(raw);
  if (
    !next ||
    next.origin !== origin ||
    next.pathname !== `/v1/Workspaces/${workspace}/Events` ||
    next.username ||
    next.password ||
    next.hash
  )
    throw fail('Twilio returned an Events continuation outside the selected workspace.');
  const params = next.searchParams;
  for (const [key, value] of params) {
    if (params.getAll(key).length !== 1)
      throw fail('Twilio returned ambiguous Events continuation parameters.');
    if (
      (key === 'EventType' && value === filters.EventType) ||
      (key === 'PageSize' && value === String(filters.PageSize)) ||
      (key === 'Page' && /^\d+$/.test(value)) ||
      (key === 'PageToken' && /^[!-~]{1,2048}$/.test(value)) ||
      ((key === 'StartDate' || key === 'EndDate') &&
        date.safeParse(value).success &&
        Date.parse(value) === Date.parse(filters[key]))
    )
      continue;
    throw fail('Twilio returned an unexpected Events continuation filter.');
  }
  return params.get('PageToken') ?? undefined;
}

// https://www.twilio.com/docs/taskrouter/api/event
// https://www.twilio.com/docs/taskrouter/api/event/reference#task-events
export const taskEvents = triggerGroup(spec, {
  key: 'taskrouter',
  name: 'TaskRouter Task Events',
  description: 'Watch task creation and completion in a selected TaskRouter workspace.',
  selectionSchema: selection,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    async pollEvents(ctx) {
      const { workspaceSid: workspace } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select an authorized TaskRouter workspace.'
      );
      const { accountSid: account } = parseWithServiceError(
        identity,
        ctx.auth,
        'Reconnect the intended Twilio account.'
      );
      const client = new TaskRouterClient(ctx.auth.token, account);
      const now = Date.now();
      if (ctx.input.state == null) {
        parseWithServiceError(
          z.object({ sid: z.literal(workspace), account_sid: z.literal(account) }),
          await client.getWorkspace(workspace),
          'Twilio did not confirm the selected workspace and account.'
        );
        return {
          events: [],
          updatedState: {
            accountSid: account,
            workspaceSid: workspace,
            nextStart: Math.ceil(now / second) * second
          }
        };
      }

      const saved = parseWithServiceError(
        checkpoint,
        ctx.input.state,
        'Invalid TaskRouter Events checkpoint.'
      );
      if (saved.accountSid !== account || saved.workspaceSid !== workspace)
        throw fail(
          'The TaskRouter Events checkpoint belongs to a different account or workspace.'
        );
      // Avoid issuing a request too close to Twilio's 30-day StartDate cutoff.
      if (saved.nextStart < now - 30 * day + settleMs)
        throw fail(
          'The TaskRouter Events checkpoint is beyond the available history. Re-enable the watch to start again.'
        );
      const settled = Math.floor((now - settleMs) / second) * second;
      const end = Math.min(settled, saved.nextStart + day);
      if (end <= saved.nextStart) return { events: [] };
      const accepted = new Map<string, Event>();
      let requests = 0;

      async function read(
        type: Event['type'],
        from: number,
        to: number
      ): Promise<Event[] | 'budget' | 'saturated'> {
        const filters: TaskEventFilters = {
          StartDate: new Date(from).toISOString(),
          EndDate: new Date(to).toISOString(),
          EventType: type,
          PageSize: pageSize
        };
        const seen = new Set<string>();
        const cursors = new Set<string>();
        const found: Event[] = [];
        let token: string | undefined;
        do {
          if (requests === maxRequests) return 'budget';
          requests++;
          const result = parseWithServiceError(
            page,
            await client.listTaskEvents(workspace, filters, token),
            'Twilio returned an invalid TaskRouter Events page.'
          );
          const size = result.meta.page_size;
          if (result.events.length > size)
            throw fail('Twilio returned more TaskRouter Events than the page size.');
          for (const event of result.events) {
            if (
              event.account_sid !== account ||
              event.workspace_sid !== workspace ||
              event.event_type !== type
            )
              throw fail(
                'Twilio returned an Event outside the selected account, workspace, or event type.'
              );
            const at = Date.parse(event.event_date);
            if (at < from || at > to || seen.has(event.sid))
              throw fail('Twilio returned a duplicate or out-of-window TaskRouter Event.');
            seen.add(event.sid);
            // EndDate is inclusive at Twilio. The boundary belongs to the next range.
            if (at === to) continue;
            const attributes = event.event_data;
            found.push({
              eventSid: event.sid,
              type,
              taskSid: event.resource_sid,
              workspaceSid: workspace,
              taskQueueSid: attributes?.task_queue_sid,
              workflowSid: attributes?.workflow_sid,
              timestamp: event.event_date,
              data: {
                account_sid: account,
                timestamp: event.event_date,
                payload: {
                  ...attributes,
                  workspace_sid: workspace,
                  task_sid: event.resource_sid
                }
              }
            });
          }
          const link = result.meta.next_page_url;
          token = link === null ? undefined : continuation(link, workspace, filters);
          assertNewPageToken(cursors, token, () =>
            fail('Twilio repeated a TaskRouter Events page token; progress was not saved.')
          );
          if (token) continue;
          // A full page without a token could be truncated.
          if (link !== null || result.events.length === size) return 'saturated';
        } while (token);
        return found;
      }

      let nextStart = saved.nextStart;
      let sliceMs = saved.sliceMs ?? hour;
      while (nextStart < end && requests < maxRequests) {
        const to = Math.min(end, nextStart + sliceMs);
        const requestsBeforeSlice = requests;
        const created = await read('task.created', nextStart, to);
        const completed = Array.isArray(created)
          ? await read('task.completed', nextStart, to)
          : created;
        if (!Array.isArray(created) || !Array.isArray(completed)) {
          // Only a slice that consumed the whole budget proves it needs a smaller
          // retry. Otherwise resume here with a fresh budget on the next poll.
          if (completed === 'budget' && requestsBeforeSlice !== 0) break;
          sliceMs = Math.floor((to - nextStart) / (2 * second)) * second;
          if (sliceMs < second)
            throw fail(
              'A single second of TaskRouter Events exceeds the available page or request budget; progress was not saved.'
            );
          if (completed === 'budget') break;
          continue;
        }
        // A slice is atomic across both families. Discard any partial slice.
        for (const event of [...created, ...completed]) {
          if (accepted.has(event.eventSid))
            throw fail('Twilio repeated a TaskRouter Event across windows or types.');
          accepted.set(event.eventSid, event);
        }
        nextStart = to;
      }

      const events = [...accepted.values()]
        .sort(
          (a, b) =>
            Date.parse(a.timestamp) - Date.parse(b.timestamp) ||
            a.eventSid.localeCompare(b.eventSid)
        )
        .map(payload => ({ payload, idempotencyKey: payload.eventSid }));
      return {
        events,
        updatedState: {
          accountSid: account,
          workspaceSid: workspace,
          nextStart,
          ...(nextStart < settled && sliceMs < hour ? { sliceMs } : {})
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    parseWithServiceError(identity, ctx.auth, 'Reconnect the intended Twilio account.')
  ])
  .build();

const taskTrigger = (type: Event['type'], key: string, name: string) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(taskEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['taskSid', 'workspaceSid', 'taskQueueSid'])
    .matches(payload => eventSchema.safeParse(payload).data?.type === type)
    .map(async ({ input: { eventSid, type, ...output } }) => ({ type, id: eventSid, output }))
    .build();

export const triggers = [
  taskTrigger('task.created', 'task_created', 'Task Created'),
  taskTrigger('task.completed', 'task_completed', 'Task Completed')
];
