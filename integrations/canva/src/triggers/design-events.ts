import { createHash } from 'node:crypto';
import { ServiceError } from '@lowerdeck/error';
import { createApiServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { CANVA_CONTINUATION_INVALID, Client } from '../lib/client';
import { spec } from '../spec';

const seconds = z.int().nonnegative();
const identity = z.object({ userId: z.string().min(1), teamId: z.string().min(1) });
const MAX_PAGES_PER_POLL = 4;
const CURSOR_HISTORY = 32;
const cursorFingerprint = (cursor: string) =>
  createHash('sha256').update(cursor).digest('hex');
const pendingScan = z.object({
  until: seconds,
  position: z
    .object({
      continuation: z.string().min(1),
      lastModified: seconds.optional(),
      recentCursors: z
        .array(z.string().regex(/^[0-9a-f]{64}$/))
        .min(1)
        .max(CURSOR_HISTORY)
    })
    .optional()
});
const checkpoint = identity.extend({ through: seconds, pending: pendingScan.optional() });
const design = z.object({
  designId: z.string().min(1),
  title: z.string().optional(),
  createdAt: seconds,
  updatedAt: seconds
});
const eventSchema = design.extend({ type: z.enum(['design.created', 'design.updated']) });
type DesignEvent = z.infer<typeof eventSchema>;
type CanvaAuth = { token: string; userId?: string; teamId?: string };

const connectedIdentity = async (auth: CanvaAuth, client?: Client) =>
  auth.userId && auth.teamId
    ? { userId: auth.userId, teamId: auth.teamId }
    : (client ?? new Client(auth)).getCurrentIdentity();

const eventKey = (event: DesignEvent) =>
  JSON.stringify([
    event.type,
    event.designId,
    event.type === 'design.created' ? event.createdAt : event.updatedAt
  ]);
const invalid = (message: string) => createApiServiceError(message);

export const designEvents = triggerGroup(spec, {
  key: 'design_events',
  name: 'Design Events',
  description:
    'Watch for newly created or recently updated designs visible to your Canva account.',
  eventSchema
})
  .routingMatchers(async ctx => [await connectedIdentity(ctx.auth)])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const client = new Client(ctx.auth, 8_000);
      const owner = await connectedIdentity(ctx.auth, client);
      const now = Math.floor(Date.now() / 1000);
      if (ctx.input.state === null)
        return { events: [], updatedState: { ...owner, through: now } };

      const saved = checkpoint.safeParse(ctx.input.state);
      if (
        !saved.success ||
        saved.data.userId !== owner.userId ||
        saved.data.teamId !== owner.teamId
      )
        throw invalid(
          'The design checkpoint does not match the connected Canva user and team.'
        );

      const { through, pending } = saved.data;
      if (pending && pending.until <= through)
        throw invalid('The pending Canva design scan has an invalid time window.');
      const until = pending?.until ?? now - 120;
      if (until <= through) return { events: [] };

      const events = new Map<string, DesignEvent>();
      const result = (updatedState: z.infer<typeof checkpoint>) => ({
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload })),
        updatedState
      });
      const restart = () => {
        ctx.warn('canva_design_poll_restart_continuation');
        return result({ ...owner, through, pending: { until } });
      };
      let position = pending?.position;
      for (let i = 0; i < MAX_PAGES_PER_POLL; i++) {
        const continuation = position?.continuation;
        if (
          position &&
          position.recentCursors.at(-1) !== cursorFingerprint(position.continuation)
        )
          throw invalid('The pending Canva design scan has an invalid continuation.');

        let page: Awaited<ReturnType<Client['listDesigns']>>;
        try {
          page = await client.listDesigns({
            sortBy: 'modified_descending',
            limit: 100,
            continuation
          });
        } catch (failure) {
          if (
            continuation &&
            failure instanceof ServiceError &&
            failure.data.reason === CANVA_CONTINUATION_INVALID
          )
            return restart();
          throw failure;
        }

        // Validate the entire page before publishing any of it or using its cutoff.
        const parsed = z.array(design).max(100).safeParse(page.designs);
        if (!parsed.success) throw invalid('Canva returned invalid design metadata.');
        let lastModified = position?.lastModified;
        for (const row of parsed.data) {
          if (lastModified !== undefined && row.updatedAt > lastModified) {
            if (continuation) return restart();
            throw invalid('Canva returned designs outside the requested modification order.');
          }
          lastModified = row.updatedAt;
        }
        for (const row of parsed.data) {
          if (row.createdAt > through && row.createdAt <= until) {
            const event = { ...row, type: 'design.created' } as const;
            events.set(eventKey(event), event);
          }
          if (row.updatedAt > Math.max(through, row.createdAt) && row.updatedAt <= until) {
            const event = { ...row, type: 'design.updated' } as const;
            events.set(eventKey(event), event);
          }
        }
        if (!page.continuation) return result({ ...owner, through: until });
        const fingerprint = cursorFingerprint(page.continuation);
        const recentCursors = position?.recentCursors ?? [];
        if (recentCursors.includes(fingerprint)) return restart();
        if (lastModified !== undefined && lastModified <= through)
          return result({ ...owner, through: until });
        position = {
          continuation: page.continuation,
          lastModified,
          recentCursors: [...recentCursors, fingerprint].slice(-CURSOR_HISTORY)
        };
      }

      return result({ ...owner, through, pending: { until, position } });
    }
  })
  .build();

const designTrigger = (key: string, name: string, type: DesignEvent['type']) => {
  const input = eventSchema.extend({ type: z.literal(type) });
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(designEvents)
    .input(input)
    .output(design)
    .eventAttributes(['designId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ctx => {
      const { type, ...output } = ctx.input;
      return { type, id: eventKey(ctx.input), output };
    })
    .build();
};

export const designCreated = designTrigger(
  'design_created',
  'Design Created',
  'design.created'
);
export const designUpdated = designTrigger(
  'design_updated',
  'Design Updated',
  'design.updated'
);
