import {
  getUpstreamErrorStatus,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { ElevenLabsClient } from '../lib/client';
import { elevenLabsServiceError } from '../lib/errors';
import { spec } from '../spec';

const noticeSubscription = 'voice_library_removal_notice';
const hookName = 'Voice Library Removal Events';
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const workspace = z.object({ workspaceId: id });
const webhookUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const parsed = new URL(value);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const registration = workspace.extend({ hookId: id, webhookUrl, secret: z.string().min(1) });
const hookSchema = z.object({
  webhook_id: id,
  webhook_url: z.string(),
  auth_type: z.string(),
  is_disabled: z.boolean(),
  is_auto_disabled: z.boolean(),
  usage: z.array(z.object({ usage_type: z.string() })).nullish(),
  events: z.array(z.string()).nullish()
});
const listSchema = z.object({ webhooks: z.array(hookSchema) });
const confirmation = z.object({ status: z.literal('ok') });

const eventType = z.enum([
  'voice_removal_notice',
  'voice_removal_notice_withdrawn',
  'voice_removed'
]);
const outputSchema = workspace.extend({
  voiceId: id,
  event: eventType,
  eventTimestamp: z.number().int().nonnegative(),
  futureRemovalTimestamp: z.number().int().nonnegative().optional(),
  suggestedVoices: z
    .array(z.object({ url: z.string(), name: z.string() }))
    .max(3)
    .optional()
});
const eventId = (value: z.infer<typeof outputSchema>) =>
  `${value.workspaceId}:${value.voiceId}:${value.event}:${value.eventTimestamp}`;
const account = async (client: ElevenLabsClient) => {
  const user = z.object({ workspace_id: id }).safeParse(await client.getUser());
  if (!user.success)
    throw elevenLabsServiceError('Could not verify the ElevenLabs workspace.');
  return user.data.workspace_id;
};
const listHooks = async (client: ElevenLabsClient) => {
  const result = listSchema.safeParse(await client.listWebhooks());
  if (!result.success)
    throw elevenLabsServiceError('ElevenLabs returned an invalid webhook list.');
  return result.data.webhooks;
};
const removeHook = async (
  client: ElevenLabsClient,
  saved: Pick<z.infer<typeof registration>, 'hookId' | 'webhookUrl'>,
  justCreated = false
) => {
  const hook = (await listHooks(client)).find(item => item.webhook_id === saved.hookId);
  if (!hook) return; // Workspace and authorized list were verified before accepting absence.
  if (
    (!justCreated && (hook.webhook_url !== saved.webhookUrl || hook.auth_type !== 'hmac')) ||
    hook.events?.some(event => event !== noticeSubscription) ||
    hook.usage?.some(usage => usage.usage_type !== 'Voice Library Removal Notices')
  ) {
    throw elevenLabsServiceError(
      'The ElevenLabs webhook no longer matches the original subscription.'
    );
  }
  try {
    if (hook.events?.includes(noticeSubscription) || hook.usage?.length) {
      if (
        !confirmation.safeParse(
          await client.setVoiceRemovalWebhook(saved.hookId, hookName, false)
        ).success
      ) {
        throw elevenLabsServiceError(
          'ElevenLabs did not disable the voice removal subscription.'
        );
      }
    }
    if (!confirmation.safeParse(await client.deleteWebhook(saved.hookId)).success) {
      throw elevenLabsServiceError('ElevenLabs did not confirm webhook removal.');
    }
  } catch (error) {
    if (
      getUpstreamErrorStatus(error) !== 404 ||
      (await listHooks(client)).some(item => item.webhook_id === saved.hookId)
    ) {
      throw error;
    }
  }
};

// https://elevenlabs.io/docs/eleven-api/resources/webhooks#voice-removal-webhooks
// The provider documents both a nested data object and a flat event body.
const notification = z.object({
  voice_id: id,
  future_removal_timestamp: z.number().int().nonnegative().optional(),
  suggested_voices: z
    .array(z.tuple([z.string(), z.string()]))
    .max(3)
    .optional()
});
const envelope = z.object({
  type: z.string(),
  event_timestamp: z.number().int().nonnegative(),
  data: z.unknown().optional()
});
export const voiceLibraryEvents = triggerGroup(spec, {
  key: 'voice_library_events',
  name: 'Voice Library Events',
  description: 'Watch shared voices added to your workspace for removal notices and removals.',
  eventSchema: outputSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ({ auth, input }) => {
        if (input.pageToken != null)
          throw elevenLabsServiceError('Unexpected webhook page token.');
        const client = new ElevenLabsClient(auth.token);
        const workspaceId = await account(client);
        try {
          await listHooks(client); // Including usages is an admin-only operation.
        } catch (error) {
          if (getUpstreamErrorStatus(error) === 403 || getUpstreamErrorStatus(error) === 404) {
            return { targets: [], nextPageToken: null };
          }
          throw error;
        }
        return {
          targets: [
            {
              webhookTargetIdentifier: workspaceId,
              name: 'Voice Library',
              metadata: { workspaceId },
              webhookTargetPayload: { workspaceId },
              targetOwnership: 'multi_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { auth, input } = ctx;
        const target = workspace.safeParse(input.webhookTargetPayload);
        const url = webhookUrl.safeParse(input.webhookUrl);
        const client = new ElevenLabsClient(auth.token);
        if (
          !target.success ||
          !url.success ||
          target.data.workspaceId !== input.webhookTargetIdentifier ||
          target.data.workspaceId !== (await account(client))
        ) {
          throw elevenLabsServiceError('Invalid ElevenLabs workspace or callback URL.');
        }
        const created = z
          .object({
            webhook_id: id,
            webhook_secret: z.unknown()
          })
          .safeParse(await client.createWebhook({ name: hookName, webhookUrl: url.data }));
        if (!created.success)
          throw elevenLabsServiceError('ElevenLabs did not return a valid webhook ID.');
        const { webhook_id: hookId, webhook_secret: secret } = created.data;
        const saved = { ...target.data, hookId, webhookUrl: url.data };
        try {
          if (typeof secret !== 'string' || !secret)
            throw elevenLabsServiceError('ElevenLabs did not return a signing secret.');
          if (
            !confirmation.safeParse(
              await client.setVoiceRemovalWebhook(hookId, hookName, true)
            ).success
          ) {
            throw elevenLabsServiceError(
              'ElevenLabs did not enable the voice removal subscription.'
            );
          }
          const hook = (await listHooks(client)).find(item => item.webhook_id === hookId);
          if (
            !hook ||
            hook.webhook_url !== saved.webhookUrl ||
            hook.auth_type !== 'hmac' ||
            hook.is_disabled ||
            hook.is_auto_disabled ||
            hook.events?.length !== 1 ||
            hook.events[0] !== noticeSubscription
          ) {
            throw elevenLabsServiceError(
              'ElevenLabs webhook settings did not match the request.'
            );
          }
          return {
            webhookRegistrationIdentifier: hookId,
            webhookRegistrationPayload: { ...saved, secret }
          };
        } catch (error) {
          try {
            await removeHook(client, saved, true);
          } catch {
            ctx.warn('elevenlabs_webhook_rollback_failed');
          }
          throw error;
        }
      },
      webhookUnregister: async ({ auth, input }) => {
        const saved = registration.safeParse(input.webhookRegistrationPayload);
        const client = new ElevenLabsClient(auth.token);
        if (
          !saved.success ||
          (input.webhookRegistrationIdentifier &&
            input.webhookRegistrationIdentifier !== saved.data.hookId) ||
          saved.data.workspaceId !== (await account(client))
        ) {
          throw elevenLabsServiceError(
            'The saved webhook does not match the connected ElevenLabs workspace.'
          );
        }
        await removeHook(client, saved.data);
      }
    },
    process: async ctx => {
      const { input } = ctx;
      const skip = (reason: string, status: number) => {
        const code = `elevenlabs_webhook_${reason}`;
        if (status === 200) ctx.info(code);
        else ctx.warn(code);
        return skipWebhook(code, {
          status,
          body: '',
          headers: status === 405 ? { Allow: 'POST' } : undefined
        });
      };
      const saved = registration.safeParse(input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const request = input.request;
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const signature = request.headers.get('elevenlabs-signature') ?? '';
      const parts = signature.split(',').map(part => part.trim());
      const times = parts.filter(part => part.startsWith('t='));
      const digests = parts.filter(part => part.startsWith('v0='));
      const time = times[0]?.slice(2);
      const digest = digests[0];
      if (
        times.length !== 1 ||
        digests.length !== 1 ||
        !time ||
        !/^\d{1,12}$/.test(time) ||
        !digest ||
        !/^v0=[a-f0-9]{64}$/.test(digest)
      )
        return skip('signature_invalid', 401);
      if (Math.abs(Date.now() - Number(time) * 1000) > 30 * 60 * 1000)
        return skip('timestamp_invalid', 401);
      const bytes = Buffer.from(await request.arrayBuffer());
      if (
        !verifyHmacSignature({
          secret: saved.data.secret,
          payload: Buffer.concat([Buffer.from(`${time}.`), bytes]),
          signature: digest,
          digest: 'hex',
          prefix: 'v0='
        })
      )
        return skip('signature_invalid', 401);
      // The protocol sends no workspace or hook ID. The secret generated for
      // this specific workspace webhook authenticates its saved identity.
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        return skip('body_invalid', 400);
      }
      const body = envelope.safeParse(raw);
      if (!body.success) return skip('envelope_invalid', 400);
      const event = eventType.safeParse(body.data.type);
      if (!event.success) return skip('event_unsupported', 200);
      const details = notification.safeParse(body.data.data ?? raw);
      if (
        !details.success ||
        (event.data === 'voice_removal_notice' &&
          details.data.future_removal_timestamp == null)
      ) {
        return skip('event_invalid', 400);
      }
      const payload = {
        workspaceId: saved.data.workspaceId,
        voiceId: details.data.voice_id,
        event: event.data,
        eventTimestamp: body.data.event_timestamp,
        futureRemovalTimestamp: details.data.future_removal_timestamp,
        suggestedVoices: details.data.suggested_voices?.map(([url, name]) => ({ url, name }))
      };
      // Automatic webhook routing uses the verified workspace subscription.
      return {
        events: [{ payload, idempotencyKey: eventId(payload), matchers: [] }],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => [])
  .build();

export const voiceLibraryRemoval = SlateTrigger.create(spec, {
  key: 'voice_library_removal',
  name: 'Voice Library Removal',
  description:
    'A shared voice is scheduled for removal, its notice is withdrawn, or it is removed.'
})
  .triggerGroup(voiceLibraryEvents)
  .input(outputSchema)
  .output(outputSchema)
  .eventAttributes(['workspaceId', 'voiceId', 'event'])
  .matches(value => outputSchema.safeParse(value).success)
  .map(async ({ input }) => ({ type: input.event, id: eventId(input), output: input }))
  .build();
