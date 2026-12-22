import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  type SlateWebhookTarget,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { DocsBotAdminClient } from '../lib/client';
import { spec } from '../spec';
import { botIdentifier, botIdentity, signingKey, targetIdentifier } from './identity';

const kinds = [
  'lead.created',
  'deep_research.done',
  'conversation.escalated',
  'conversation.rated'
] as const;
const kindSchema = z.enum(kinds);
const registration = botIdentity.extend({ webhookId: botIdentifier, signingKey });
const opaqueId = z.string().min(1).max(128);
const dateTime = z.iso.datetime({ local: true, offset: true });
const common = botIdentity.extend({ event: z.string().min(1) });
const bodies = {
  'lead.created': z.object({ lead: z.looseObject({ id: opaqueId, createdAt: dateTime }) }),
  'deep_research.done': z.object({
    research: z.looseObject({ jobId: opaqueId, completedAt: dateTime })
  }),
  'conversation.escalated': z.object({
    conversation: z.looseObject({ id: opaqueId, escalatedAt: dateTime })
  }),
  'conversation.rated': z.object({
    conversation: z.looseObject({
      id: opaqueId,
      ratedAt: dateTime,
      answerId: opaqueId,
      rating: z.number()
    })
  })
};
const outputSchema = botIdentity.extend({
  entityId: opaqueId,
  occurredAt: dateTime,
  entity: z.record(z.string(), z.unknown())
});
const eventSchema = outputSchema.extend({
  event: kindSchema,
  deliveryId: z.string().regex(/^[a-f0-9]{64}$/)
});
const webhookIdSchema = z.object({ id: botIdentifier });
const createdSchema = webhookIdSchema.extend({
  targetUrl: z.string(),
  events: z.array(kindSchema),
  status: z.literal('active'),
  expirationDate: z.null().optional()
});
const listedSchema = z.array(webhookIdSchema);

const verifyBot = async (client: DocsBotAdminClient, target: z.infer<typeof botIdentity>) => {
  const bot = await client.getBot(target.teamId, target.botId);
  if (bot?.id !== target.botId)
    throw createApiServiceError('DocsBot returned a different bot.');
  return bot;
};

const deleteWebhook = async (
  client: DocsBotAdminClient,
  target: z.infer<typeof botIdentity>,
  webhookId: string
) => {
  let result: unknown;
  try {
    result = await client.deleteBotWebhook(target.teamId, target.botId, webhookId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    // Permission and a missing hook may both yield 404. Only accept an
    // authorized, complete webhook list confirming that this ID is absent.
    const listed = listedSchema.safeParse(
      await client.listBotWebhooks(target.teamId, target.botId)
    );
    if (!listed.success || listed.data.some(hook => hook.id === webhookId)) throw error;
    return;
  }
  const deleted = z
    .object({ id: z.literal(webhookId), message: z.literal('success') })
    .safeParse(result);
  if (!deleted.success)
    throw createApiServiceError('DocsBot did not confirm removal of the webhook.');
};

const maxAge = 24 * 60 * 60 * 1000;
const lag = 5 * 60 * 1000;
const absoluteTime = (iso: string) =>
  Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(iso) ? iso : `${iso}Z`);

export const botEvents = triggerGroup(spec, {
  key: 'bot_events',
  name: 'DocsBot Events',
  description: 'Receives signed events for DocsBot bots with a configured signing key.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid DocsBot webhook discovery page token.');
        const client = new DocsBotAdminClient(ctx.auth.token);
        const targets: SlateWebhookTarget[] = [];
        for (const { teamId, botId } of ctx.auth.webhookSigningKeys ?? []) {
          try {
            const target = { teamId, botId };
            const bot = await verifyBot(client, target);
            targets.push({
              webhookTargetIdentifier: targetIdentifier(target),
              webhookTargetPayload: target,
              targetOwnership: 'single_user' as const,
              name: bot.name || botId,
              metadata: target
            });
          } catch (error) {
            const status = getUpstreamErrorStatus(error);
            if (status !== 403 && status !== 404) throw error;
          }
        }
        return { targets, nextPageToken: null };
      },
      webhookRegister: async ctx => {
        const { webhookTargetIdentifier, webhookTargetPayload, webhookUrl } = ctx.input;
        const target = parseWithServiceError(
          botIdentity,
          webhookTargetPayload,
          'Invalid DocsBot webhook target.'
        );
        if (webhookTargetIdentifier !== targetIdentifier(target)) {
          throw createApiServiceError('DocsBot webhook target identity does not match.');
        }
        const key = ctx.auth.webhookSigningKeys?.find(
          entry => targetIdentifier(entry) === webhookTargetIdentifier
        )?.signingKey;
        if (!key)
          throw createApiServiceError(
            'Provide the signing key for this DocsBot bot in the connection.'
          );
        const endpoint = URL.canParse(webhookUrl) ? new URL(webhookUrl) : undefined;
        if (
          !endpoint ||
          endpoint.protocol !== 'https:' ||
          endpoint.username ||
          endpoint.password ||
          endpoint.hash
        ) {
          throw createApiServiceError('DocsBot requires a valid HTTPS webhook URL.');
        }
        const client = new DocsBotAdminClient(ctx.auth.token);
        await verifyBot(client, target);
        const result = await client.createBotWebhook(target.teamId, target.botId, {
          targetUrl: webhookUrl,
          events: [...kinds],
          label: 'Bot events'
        });
        const created = createdSchema.safeParse(result);
        if (
          !created.success ||
          created.data.targetUrl !== webhookUrl ||
          created.data.events.length !== kinds.length ||
          !kinds.every(kind => created.data.events.includes(kind))
        ) {
          const recoverable = webhookIdSchema.safeParse(result);
          if (recoverable.success) await deleteWebhook(client, target, recoverable.data.id);
          throw createApiServiceError('DocsBot returned an unverified webhook configuration.');
        }
        return {
          webhookRegistrationIdentifier: created.data.id,
          webhookRegistrationPayload: {
            ...target,
            webhookId: created.data.id,
            signingKey: key
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid DocsBot webhook registration.'
        );
        const client = new DocsBotAdminClient(ctx.auth.token);
        await verifyBot(client, saved);
        await deleteWebhook(client, saved, saved.webhookId);
      }
    },
    // https://docsbot.ai/documentation/developer/webhooks-api
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `docsbot_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const signature = request.headers.get('x-docsbot-signature');
      if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature))
        return skip('signature_invalid', 401);
      let raw: Buffer;
      try {
        raw = Buffer.from(await request.arrayBuffer());
      } catch {
        return skip('body_invalid', 400);
      }
      if (
        !verifyHmacSignature({
          secret: saved.data.signingKey,
          payload: raw,
          signature,
          prefix: 'sha256=',
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let json: unknown;
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        return skip('json_invalid', 400);
      }
      const body = common.safeParse(json);
      if (!body.success) return skip('envelope_invalid', 400);
      if (targetIdentifier(body.data) !== targetIdentifier(saved.data))
        return skip('target_mismatch', 403);
      if (request.headers.get('x-docsbot-event') !== body.data.event)
        return skip('event_header_mismatch', 400);
      const kind = kindSchema.safeParse(body.data.event);
      if (!kind.success) return skip('event_unsupported', 200);

      let fields: Pick<z.infer<typeof outputSchema>, 'entityId' | 'occurredAt' | 'entity'>;
      let unique: string[] = [];
      if (kind.data === 'lead.created') {
        const parsed = bodies[kind.data].safeParse(json);
        if (!parsed.success) return skip('envelope_invalid', 400);
        const lead = parsed.data.lead;
        fields = { entityId: lead.id, occurredAt: lead.createdAt, entity: lead };
        // DocsBot uses the conversation ID as the lead ID even if a deleted
        // lead is captured again. Updates preserve the original createdAt.
        unique = [lead.createdAt];
      } else if (kind.data === 'deep_research.done') {
        const parsed = bodies[kind.data].safeParse(json);
        if (!parsed.success) return skip('envelope_invalid', 400);
        const research = parsed.data.research;
        fields = {
          entityId: research.jobId,
          occurredAt: research.completedAt,
          entity: research
        };
      } else if (kind.data === 'conversation.escalated') {
        const parsed = bodies[kind.data].safeParse(json);
        if (!parsed.success) return skip('envelope_invalid', 400);
        const conversation = parsed.data.conversation;
        fields = {
          entityId: conversation.id,
          occurredAt: conversation.escalatedAt,
          entity: conversation
        };
        unique = [conversation.escalatedAt];
      } else {
        const parsed = bodies[kind.data].safeParse(json);
        if (!parsed.success) return skip('envelope_invalid', 400);
        const conversation = parsed.data.conversation;
        fields = {
          entityId: conversation.id,
          occurredAt: conversation.ratedAt,
          entity: conversation
        };
        unique = [conversation.answerId, conversation.ratedAt];
      }
      // DocsBot supplies no attempt timestamp or delivery ID. The signed
      // business timestamp bounds replays, while the stable entity identity
      // and occurrence details deduplicate repeat deliveries.
      const age = Date.now() - absoluteTime(fields.occurredAt);
      if (!Number.isFinite(age) || age < -lag || age >= maxAge)
        return skip('event_stale', 401);
      const deliveryId = createHash('sha256')
        .update(
          JSON.stringify([
            body.data.teamId,
            body.data.botId,
            kind.data,
            fields.entityId,
            ...unique
          ])
        )
        .digest('hex');
      return {
        events: [
          {
            payload: { ...body.data, ...fields, event: kind.data, deliveryId },
            // Automatic groups route by verified bot target subscription.
            matchers: [],
            idempotencyKey: deliveryId
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic groups route by bot target subscription.
  .build();

const labels = [
  'Lead Created',
  'Deep Research Done',
  'Conversation Escalated',
  'Conversation Rated'
] as const;
export const docsBotTriggers = kinds.map((event, index) => {
  const input = eventSchema.extend({ event: z.literal(event) });
  return SlateTrigger.create(spec, { key: event.replace('.', '_'), name: labels[index]! })
    .triggerGroup(botEvents)
    .input(input)
    .output(outputSchema)
    .eventAttributes(['teamId', 'botId', 'entityId'])
    .matches(payload => input.safeParse(payload).success)
    .map(async ({ input: { event, deliveryId: id, ...output } }) => ({
      type: event,
      id,
      output
    }))
    .build();
});
