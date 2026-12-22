import { createHash } from 'node:crypto';
import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { dockerHubServiceError } from '../lib/errors';
import { spec } from '../spec';

const action = 'repo.tag.push';
const settleMs = 120_000;
const pageBudget = 4;
const maxWindowMs = 86_400_000;
const namespace = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const selectionSchema = z.object({
  account: namespace.describe('Docker organization namespace whose activity log you can view.')
});
const instant = z
  .int()
  .min(0)
  .max(8_640_000_000_000_000 - 1000);
const stateSchema = selectionSchema.extend({
  username: z.string().min(1),
  from: instant,
  resume: z.object({ to: instant, page: z.int().min(2) }).optional()
});
const outputSchema = z.object({
  account: namespace,
  repository: z.string(),
  actor: z.string(),
  timestamp: z.iso.datetime({ offset: true }),
  tag: z.string(),
  digest: z.string()
});
const eventSchema = outputSchema.extend({ kind: z.literal(action) });
const auditRow = z.object({ account: namespace, action: z.string() });
const pushRow = auditRow.extend({
  name: z.string().min(1).max(256),
  actor: z.string().min(1).max(256),
  timestamp: z.iso.datetime({ offset: true }),
  data: z.object({ tag: z.string().min(1).max(128), digest: z.string().min(1).max(256) })
});
type PushEvent = z.infer<typeof eventSchema>;
// Docker exposes no audit event ID. Only indistinguishable push records coalesce.
const eventId = (e: PushEvent) =>
  `${e.account}:${createHash('sha256')
    .update(JSON.stringify([e.kind, e.repository, e.actor, e.timestamp, e.tag, e.digest]))
    .digest('hex')}`;

export let repositoryAudit = triggerGroup(spec, {
  key: 'repository_audit',
  name: 'Docker Hub Repository Activity',
  description: 'Checks a Docker organization’s activity log for image tag pushes.',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { account } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Choose a Docker Hub organization namespace.'
      );
      const username = ctx.auth.username;
      const scope = { account, username };
      const previous = parseWithServiceError(
        stateSchema.nullable(),
        ctx.input.state,
        'Docker Hub activity checkpoint is invalid.'
      );
      if (previous && (previous.account !== account || previous.username !== username)) {
        throw dockerHubServiceError(
          'The activity checkpoint belongs to a different Docker account or connection.'
        );
      }

      const client = new Client(ctx.auth);
      const readPage = async (from: number, to: number, page: number) =>
        parseWithServiceError(
          z.object({ results: z.array(z.unknown()).max(25) }),
          await client.listAuditLogs(account, {
            action,
            from: new Date(from).toISOString(),
            to: new Date(to).toISOString(),
            page,
            pageSize: 25
          }),
          'Docker Hub returned an invalid activity log page.'
        ).results;
      const now = Date.now();
      if (!previous) {
        await readPage(now - settleMs, now, 1);
        return { events: [], updatedState: { ...scope, from: now } };
      }

      const { from } = previous;
      const to = previous.resume?.to ?? Math.min(now - settleMs, from + maxWindowMs);
      if (previous.resume && (to <= from || to - from > maxWindowMs)) {
        throw dockerHubServiceError(
          'The Docker Hub activity continuation has an invalid time window.'
        );
      }
      if (to <= from) return { events: [] };
      const events = new Map<string, { payload: PushEvent; idempotencyKey: string }>();
      let page = previous.resume?.page ?? 1;
      for (let i = 0; i < pageBudget; i++, page++) {
        // The API doesn't specify inclusivity. Pad the request and apply exact bounds locally.
        const rows = await readPage(from - 1000, to + 1000, page);
        if (!rows.length)
          return { events: [...events.values()], updatedState: { ...scope, from: to } };
        for (const raw of rows) {
          const row = parseWithServiceError(
            auditRow,
            raw,
            'Docker Hub returned an invalid audit record.'
          );
          if (row.account !== account) {
            throw dockerHubServiceError(
              'Docker Hub returned an audit record from a different account.'
            );
          }
          if (row.action !== action) continue;
          const parsed = pushRow.safeParse(raw);
          if (!parsed.success) {
            ctx.warn('docker_hub_push_record_skipped');
            continue;
          }
          const push = parsed.data;
          if (
            !push.name.startsWith(`${account}/`) ||
            !/^[a-z0-9][a-z0-9._-]*$/.test(push.name.slice(account.length + 1))
          ) {
            throw dockerHubServiceError(
              'Docker Hub returned a tag push outside the selected account.'
            );
          }
          const when = Date.parse(push.timestamp);
          if (when < from || when >= to) continue;
          const payload: PushEvent = {
            kind: action,
            account,
            repository: push.name,
            actor: push.actor,
            timestamp: push.timestamp,
            tag: push.data.tag,
            digest: push.data.digest
          };
          const id = eventId(payload);
          events.set(id, { payload, idempotencyKey: id });
        }
      }
      return {
        events: [...events.values()],
        updatedState: { ...scope, from, resume: { to, page } }
      };
    }
  })
  .routingMatchers(async ctx => [{ username: ctx.auth.username }])
  .build();

export let repositoryTagPushed = SlateTrigger.create(spec, {
  key: 'repository_tag_pushed',
  name: 'Docker Hub Tag Pushed',
  description:
    'Triggers for tag pushes recorded in the selected Docker organization’s activity log.'
})
  .triggerGroup(repositoryAudit)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['account', 'repository', 'tag'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({
    type: kind,
    id: eventId({ kind, ...output }),
    output
  }))
  .build();
