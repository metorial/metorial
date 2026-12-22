import { createHmac } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const eventTypes = [
  'transaction.auth',
  'transaction.clearing',
  'transaction.refund',
  'card.linked'
] as const;
const target = z.object({ programId: z.string().min(1) });
const hook = z.object({
  id: z.string().min(1),
  event: z.enum(eventTypes),
  secretKey: z.string().min(1)
});
const registration = target.extend({ url: z.string().url(), hooks: z.array(hook).min(1) });
const resource = z
  .object({
    id: z.string().min(1),
    programId: z.string().nullish(),
    accountId: z.string().nullish(),
    amount: z.number().nullish(),
    currency: z.string().nullish(),
    created: z.string().nullish(),
    datetime: z.string().nullish(),
    card: z.record(z.string(), z.unknown()).nullish(),
    brand: z.record(z.string(), z.unknown()).nullish(),
    location: z.record(z.string(), z.unknown()).nullish()
  })
  .passthrough();
const eventSchema = z.object({ type: z.enum(eventTypes), programId: z.string(), resource });

const removeHooks = async (client: Client, ids: string[]) => {
  for (const id of ids) {
    try {
      await client.deleteWebhook(id);
    } catch (error) {
      if (getUpstreamErrorStatus(error) !== 404) throw error;
    }
  }
};

export const programEvents = triggerGroup(spec, {
  key: 'program_events',
  name: 'Program Events',
  description: 'Card linking and card transaction events for your programs.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const page = await new Client(ctx.auth).listPrograms({
          limit: 100,
          cursor: ctx.input.pageToken ?? undefined
        });
        const programs = parseWithServiceError(
          z.array(z.object({ id: z.string().min(1), name: z.string().nullish() })),
          page.items,
          'Fidel API returned an invalid program list.'
        );
        return {
          targets: programs.map(program => ({
            webhookTargetIdentifier: program.id,
            webhookTargetPayload: { programId: program.id },
            metadata: { programId: program.id },
            name: program.name || program.id,
            targetOwnership: 'multi_user' as const
          })),
          nextPageToken: page.last == null ? null : JSON.stringify(page.last)
        };
      },
      webhookRegister: async ctx => {
        const saved = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Fidel program target.'
        );
        if (saved.programId !== ctx.input.webhookTargetIdentifier)
          throw createApiServiceError('The Fidel program target does not match.');
        const url = ctx.input.webhookUrl;
        if (!url.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS URL for Fidel webhooks.');
        const client = new Client(ctx.auth);
        const hooks: z.infer<typeof hook>[] = [];
        const created: string[] = [];
        try {
          for (const event of eventTypes) {
            const response = await client.createWebhook(saved.programId, { event, url });
            if (typeof response.id === 'string') created.push(response.id);
            hooks.push(
              parseWithServiceError(
                hook,
                { ...response, event },
                'Fidel API returned an invalid webhook.'
              )
            );
          }
        } catch (error) {
          await removeHooks(client, created);
          throw error;
        }
        return {
          webhookRegistrationIdentifier: hooks.map(item => item.id).join(','),
          webhookRegistrationPayload: { programId: saved.programId, url, hooks }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Fidel webhook registration.'
        );
        await removeHooks(
          new Client(ctx.auth),
          saved.hooks.map(item => item.id)
        );
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        const code = `fidel_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const raw = await request.text();
      const signature = request.headers.get('x-fidel-signature');
      const timestamp = request.headers.get('x-fidel-timestamp') ?? '';
      if (!signature || !/^\d{1,16}$/.test(timestamp)) return reject('signature_missing', 401);
      if (Math.abs(Date.now() - Number(timestamp)) > 300_000)
        return reject('signature_stale', 401);
      // Every hook has its own secret, so the matching secret identifies the event type.
      const match = saved.data.hooks.find(item =>
        verifyHmacSignature({
          secret: item.secretKey,
          payload: createHmac('sha256', item.secretKey)
            .update(raw + saved.data.url + timestamp)
            .digest('base64'),
          digest: 'base64',
          signature
        })
      );
      if (!match) return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return reject('json_invalid', 400);
      }
      const data = resource.safeParse(body);
      if (!data.success) return reject('payload_invalid', 400);
      if (data.data.programId && data.data.programId !== saved.data.programId)
        return reject('program_mismatch', 403);
      // Automatic webhooks route by target subscription.
      return {
        events: [
          {
            payload: {
              type: match.event,
              programId: saved.data.programId,
              resource: data.data
            },
            matchers: [],
            idempotencyKey:
              request.headers.get('fidel-message-id') ?? `${match.event}:${data.data.id}`
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

const output = z.object({
  id: z.string(),
  eventType: z.string(),
  programId: z.string(),
  accountId: z.string().optional(),
  amount: z.number().optional(),
  currency: z.string().optional(),
  occurredAt: z.string().optional(),
  cardId: z.string().optional(),
  resource: z.record(z.string(), z.unknown())
});

const toOutput = ({ type, programId, resource: data }: z.infer<typeof eventSchema>) => ({
  type,
  id: `${type}:${data.id}`,
  output: {
    id: data.id,
    eventType: type,
    programId,
    accountId: data.accountId ?? undefined,
    amount: data.amount ?? undefined,
    currency: data.currency ?? undefined,
    occurredAt: data.datetime ?? data.created ?? undefined,
    cardId:
      type === 'card.linked'
        ? data.id
        : typeof data.card?.id === 'string'
          ? data.card.id
          : undefined,
    resource: data
  }
});

export const transactionEvent = SlateTrigger.create(spec, {
  key: 'transaction_event',
  name: 'Card Transaction',
  description: 'A linked card transaction was authorized, cleared, or refunded.'
})
  .triggerGroup(programEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['eventType', 'programId', 'cardId'])
  .matches(payload => {
    const event = eventSchema.safeParse(payload);
    return event.success && event.data.type !== 'card.linked';
  })
  .map(async ({ input }) => toOutput(input))
  .build();

export const cardLinked = SlateTrigger.create(spec, {
  key: 'card_linked',
  name: 'Card Linked',
  description: 'A payment card was linked to a program.'
})
  .triggerGroup(programEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['programId', 'cardId'])
  .matches(payload => {
    const event = eventSchema.safeParse(payload);
    return event.success && event.data.type === 'card.linked';
  })
  .map(async ({ input }) => toOutput(input))
  .build();
