import { SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { postmarkServiceError } from '../lib/errors';
import { spec } from '../spec';

const streamId = 'outbound';
const intervalSeconds = 900;
const pageSize = 500;
const readBudget = 12;
const delaySeconds = 120;
const server = z.object({ ID: z.number().int().positive() });
const record = z.object({
  RecordType: z.string().min(1),
  ID: z.number().int().positive(),
  Type: z.string().min(1),
  ServerID: z.union([z.number(), z.string()]).transform(Number).pipe(server.shape.ID),
  MessageStream: z.string(),
  MessageID: z.string(),
  Email: z.string(),
  BouncedAt: z.iso.datetime({ offset: true }),
  Description: z.string().optional()
});
const pageSchema = z.object({
  TotalCount: z.number().int().nonnegative(),
  Bounces: z.array(record).max(pageSize)
});
const stateSchema = z.object({
  serverId: server.shape.ID,
  through: z.number().int().nonnegative().max(253402300799)
});
const bounceType = z.enum([
  'HardBounce',
  'SoftBounce',
  'Transient',
  'DnsError',
  'BadEmailAddress',
  'Blocked',
  'DMARCPolicy'
]);
const eventSchema = record.extend({
  RecordType: z.literal('Bounce'),
  Type: bounceType,
  ServerID: server.shape.ID,
  MessageStream: z.literal(streamId)
});
const output = z.object({
  bounceId: z.number(),
  messageId: z.string(),
  recipient: z.string(),
  bounceType,
  bouncedAt: z.string(),
  streamId: z.string(),
  description: z.string().optional()
});
const eastern = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23'
});
const easternTime = (second: number) => eastern.format(second * 1000).replace(' ', 'T');
const hourSeconds = 3600;
const isRepeatedTime = (second: number) =>
  easternTime(second) === easternTime(second - hourSeconds) ||
  easternTime(second) === easternTime(second + hourSeconds);
const bounds = (first: number, last: number) => ({
  // Avoid ambiguous wall-clock endpoints during the fall DST overlap. Actual
  // membership is determined with BouncedAt, which carries a UTC offset.
  fromdate: easternTime(isRepeatedTime(first) ? first - 2 * hourSeconds : first),
  todate: easternTime(isRepeatedTime(last) ? last + 2 * hourSeconds : last)
});
const getServerId = async (client: Client) => {
  const parsed = server.safeParse(await client.getServer());
  if (!parsed.success)
    throw postmarkServiceError('Postmark did not return a valid server ID.');
  return parsed.data.ID;
};
const key = (serverId: number, bounceId: number) =>
  `postmark:${serverId}:${streamId}:bounce:${bounceId}`;

// https://postmarkapp.com/developer/api/bounce-api#bounces
export const bounceEvents = triggerGroup(spec, {
  key: 'bounce_events',
  name: 'Outbound Bounce Events',
  eventSchema
})
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth);
      const serverId = await getServerId(client);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state === null)
        return { events: [], updatedState: { serverId, through: now } };
      const state = stateSchema.safeParse(ctx.input.state);
      if (!state.success || state.data.serverId !== serverId) {
        throw postmarkServiceError(
          'Saved Postmark bounce checkpoint does not match the connected server.'
        );
      }
      let through = state.data.through;
      const fence = now - delaySeconds;
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let width = intervalSeconds;
      for (let reads = 0; through < fence && reads < readBudget; reads++) {
        const first = through + 1;
        const last = Math.min(through + width, fence);
        const query = {
          count: pageSize,
          messageStream: streamId,
          ...bounds(first, last + 1)
        };
        const page = pageSchema.safeParse(await client.getBounces({ ...query, offset: 0 }));
        if (!page.success)
          throw postmarkServiceError('Postmark returned an invalid bounce page.');
        if (
          (isRepeatedTime(first) || isRepeatedTime(last + 1)) &&
          page.data.TotalCount <= (readBudget - reads) * pageSize
        ) {
          // Splitting cannot narrow a range widened for the fall DST overlap. Read every page.
          while (page.data.Bounces.length < page.data.TotalCount && ++reads < readBudget) {
            const more = pageSchema.safeParse(
              await client.getBounces({ ...query, offset: page.data.Bounces.length })
            );
            if (!more.success || !more.data.Bounces.length) break;
            page.data.Bounces.push(...more.data.Bounces);
          }
        } else if (page.data.TotalCount > pageSize) {
          // The API documents offsets but no stable sort/snapshot. Split time
          // ranges until a complete single page is available instead.
          if (last === first) {
            if (through !== state.data.through) break;
            throw postmarkServiceError(
              'Too many Postmark bounces to safely scan this time range.'
            );
          }
          width = Math.floor((last - first + 1) / 2);
          continue;
        }
        if (
          page.data.TotalCount !== page.data.Bounces.length ||
          new Set(page.data.Bounces.map(bounce => bounce.ID)).size !== page.data.Bounces.length
        ) {
          throw postmarkServiceError('Postmark returned an incomplete bounce time range.');
        }
        for (const bounce of page.data.Bounces) {
          if (bounce.ServerID !== serverId || bounce.MessageStream !== streamId) {
            throw postmarkServiceError(
              'Postmark returned a bounce for a different server or stream.'
            );
          }
          const second = Math.floor(Date.parse(bounce.BouncedAt) / 1000);
          if (second < first || second > last) continue;
          const payload = eventSchema.safeParse(bounce);
          if (payload.success)
            events.push({ payload: payload.data, idempotencyKey: key(serverId, bounce.ID) });
        }
        through = last;
        if (events.length >= pageSize) break;
      }
      return { events, updatedState: { serverId, through } };
    }
  })
  .routingMatchers(async ctx => [{ serverId: await getServerId(new Client(ctx.auth)) }])
  .build();

export const emailBounced = SlateTrigger.create(spec, {
  key: 'email_bounced',
  name: 'Outbound Email Bounced'
})
  .triggerGroup(bounceEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['messageId', 'bounceType', 'streamId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'email.bounced',
    id: key(ctx.input.ServerID, ctx.input.ID),
    output: {
      bounceId: ctx.input.ID,
      messageId: ctx.input.MessageID,
      recipient: ctx.input.Email,
      bounceType: ctx.input.Type,
      bouncedAt: ctx.input.BouncedAt,
      streamId: ctx.input.MessageStream,
      description: ctx.input.Description
    }
  }))
  .build();
