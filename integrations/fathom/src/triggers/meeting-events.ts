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

const targetId = 'recordings';
const createdHook = z.object({
  id: z.string().min(1),
  secret: z.string().startsWith('whsec_')
});
const registration = z.object({
  hookId: z.string().min(1),
  secret: z.string().startsWith('whsec_')
});
const meeting = z
  .object({
    recording_id: z.number().int(),
    title: z.string(),
    url: z.string(),
    share_url: z.string().nullish(),
    created_at: z.string(),
    recording_start_time: z.string().nullish(),
    recording_end_time: z.string().nullish(),
    recorded_by: z.object({ email: z.string().nullish() }).passthrough().nullish(),
    calendar_invitees: z.array(z.record(z.string(), z.unknown())).nullish(),
    default_summary: z
      .object({ markdown_formatted: z.string().nullish() })
      .passthrough()
      .nullish(),
    action_items: z.array(z.record(z.string(), z.unknown())).nullish()
  })
  .passthrough();

export const meetingEvents = triggerGroup(spec, {
  key: 'meeting_events',
  name: 'Meeting Events',
  eventSchema: meeting
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Fathom recording discovery does not paginate.');
        return {
          targets: [
            {
              webhookTargetIdentifier: targetId,
              webhookTargetPayload: {},
              metadata: {},
              name: 'Fathom recordings',
              targetOwnership: 'single_user'
            }
          ],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        if (ctx.input.webhookTargetIdentifier !== targetId)
          throw createApiServiceError('Unknown Fathom webhook target.');
        if (!ctx.input.webhookUrl.startsWith('https://'))
          throw createApiServiceError('Use an HTTPS URL for Fathom webhooks.');
        const client = new Client(ctx.auth);
        const create = (triggeredFor: string[]) =>
          client.createWebhook({
            destinationUrl: ctx.input.webhookUrl,
            triggeredFor,
            includeSummary: true,
            includeActionItems: true
          });
        const own = ['my_recordings', 'shared_external_recordings'];
        let response: unknown;
        try {
          response = await create([
            ...own,
            'my_shared_with_team_recordings',
            'shared_team_recordings'
          ]);
        } catch (error) {
          // Team recording types are limited to team plans.
          if (getUpstreamErrorStatus(error) !== 400) throw error;
          response = await create(own);
        }
        const hook = parseWithServiceError(
          createdHook,
          response,
          'Fathom returned an invalid webhook.'
        );
        return {
          webhookRegistrationIdentifier: hook.id,
          webhookRegistrationPayload: { hookId: hook.id, secret: hook.secret }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid Fathom webhook registration.'
        );
        try {
          await new Client(ctx.auth).deleteWebhook(saved.hookId);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404) throw error;
        }
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        const code = `fathom_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status });
      };
      const saved = registration.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_invalid', 405);
      const raw = Buffer.from(await request.arrayBuffer());
      const id = request.headers.get('webhook-id');
      const timestamp = request.headers.get('webhook-timestamp') ?? '';
      const signatures = request.headers.get('webhook-signature');
      if (!id || !/^\d{1,12}$/.test(timestamp) || !signatures)
        return reject('signature_missing', 401);
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300)
        return reject('signature_stale', 401);
      const secret = Buffer.from(saved.data.secret.slice(6), 'base64');
      const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), raw]);
      const valid = signatures.split(' ').some(signature =>
        verifyHmacSignature({
          secret,
          payload: signed,
          digest: 'base64',
          signature,
          prefix: 'v1,'
        })
      );
      if (!valid) return reject('signature_invalid', 401);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return reject('json_invalid', 400);
      }
      const event = meeting.safeParse(body);
      if (!event.success) return reject('payload_invalid', 400);
      // Automatic webhooks route by target subscription.
      return {
        events: [{ payload: event.data, matchers: [], idempotencyKey: id }],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic webhooks route by target subscription.
  .build();

export const meetingContentReady = SlateTrigger.create(spec, {
  key: 'meeting_content_ready',
  name: 'Meeting Content Ready',
  description:
    'A recorded meeting finished processing and its summary and action items are ready.'
})
  .triggerGroup(meetingEvents)
  .input(meeting)
  .output(
    z.object({
      recordingId: z.number(),
      title: z.string(),
      url: z.string(),
      shareUrl: z.string().optional(),
      createdAt: z.string(),
      recordingStartTime: z.string().optional(),
      recordingEndTime: z.string().optional(),
      recordedByEmail: z.string().optional(),
      calendarInvitees: z.array(z.record(z.string(), z.unknown())).optional(),
      summaryMarkdown: z.string().optional(),
      actionItems: z.array(z.record(z.string(), z.unknown())).optional()
    })
  )
  .eventAttributes(['recordingId', 'recordedByEmail'])
  .matches(payload => meeting.safeParse(payload).success)
  .map(async ({ input }) => ({
    type: 'meeting.content_ready',
    id: String(input.recording_id),
    output: {
      recordingId: input.recording_id,
      title: input.title,
      url: input.url,
      shareUrl: input.share_url ?? undefined,
      createdAt: input.created_at,
      recordingStartTime: input.recording_start_time ?? undefined,
      recordingEndTime: input.recording_end_time ?? undefined,
      recordedByEmail: input.recorded_by?.email ?? undefined,
      calendarInvitees: input.calendar_invitees ?? undefined,
      summaryMarkdown: input.default_summary?.markdown_formatted ?? undefined,
      actionItems: input.action_items ?? undefined
    }
  }))
  .build();
