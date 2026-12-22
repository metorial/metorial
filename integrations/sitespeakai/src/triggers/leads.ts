import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const overlap = 60 * 60_000;
const value = z.union([z.string(), z.number()]).transform(String);
const optional = value.nullish();
const row = z.object({
  id: value,
  created_at: z.string().nullish(),
  chatbot_id: optional,
  visitor_id: optional,
  name: optional,
  email: optional,
  phone: optional
});
const text = z.string().nullable();
const eventSchema = z.object({
  leadId: z.string(),
  chatbotId: z.string(),
  chatbotName: text,
  visitorId: text,
  name: text,
  email: text,
  phone: text,
  createdAt: z.string()
});
const stateSchema = z.object({
  through: z.number(),
  seen: z.array(z.tuple([z.string(), z.number()]))
});

export const leadActivity = triggerGroup(spec, {
  key: 'lead_activity',
  name: 'Lead Activity',
  description: 'Leads captured by the chatbots of the SiteSpeakAI account.',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved SiteSpeakAI lead checkpoint is invalid.'
            );
      const client = new Client(ctx.auth);
      const chatbots = parseWithServiceError(
        z.array(z.object({ id: value, name: z.string().nullish() })),
        await client.listChatbots(),
        'SiteSpeakAI returned an invalid chatbot list.'
      );
      if (chatbots.length > 100) ctx.warn('sitespeakai_chatbots_truncated');
      const previous = new Map(state?.seen);
      const window = new Map(state?.seen);
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      let through = state?.through ?? 0;
      for (const chatbot of chatbots.slice(0, 100)) {
        for (const item of await client.getLeads(chatbot.id)) {
          const lead = row.safeParse(item);
          // Timestamps carry no zone; they are only compared with each other.
          const at = Date.parse(`${lead.data?.created_at?.replace(' ', 'T')}Z`);
          if (!lead.success || Number.isNaN(at)) {
            ctx.warn('sitespeakai_lead_skipped');
            continue;
          }
          const key = seenEntryKey(`${chatbot.id}:${lead.data.id}`);
          through = Math.max(through, at);
          if (state && at < state.through - overlap) continue;
          window.set(key, at);
          if (!state || previous.has(key)) continue;
          events.push({
            idempotencyKey: `${chatbot.id}:${lead.data.id}`,
            payload: {
              leadId: lead.data.id,
              chatbotId: chatbot.id,
              chatbotName: chatbot.name ?? null,
              visitorId: lead.data.visitor_id ?? null,
              name: lead.data.name ?? null,
              email: lead.data.email ?? null,
              phone: lead.data.phone ?? null,
              createdAt: lead.data.created_at!
            }
          });
        }
      }
      return {
        events,
        updatedState: {
          through,
          seen: [...window].filter(([, at]) => at >= through - overlap)
        }
      };
    }
  })
  .build();

export const leadCaptured = SlateTrigger.create(spec, {
  key: 'lead_captured',
  name: 'Lead Captured',
  description: 'A chatbot captured a new lead.'
})
  .triggerGroup(leadActivity)
  .input(eventSchema)
  .output(eventSchema)
  .eventAttributes(['leadId', 'chatbotId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input }) => ({
    id: `${input.chatbotId}:${input.leadId}`,
    type: 'lead.captured',
    output: input
  }))
  .build();
