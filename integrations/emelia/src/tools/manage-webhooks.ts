import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { EmeliaClient } from '../lib/client';
import { spec } from '../spec';

const webhookEvents = [
  'EMAIL_SENT',
  'OPENED',
  'CLICKED',
  'WEBSITE_VISITED',
  'MAIL_REPLIED',
  'BOUNCED',
  'UNSUBSCRIBED',
  'VISITED',
  'INVITED',
  'ACCEPTED',
  'MESSAGE_SENT',
  'INMAIL_SENT',
  'LIKED',
  'LINKEDIN_REPLIED',
  'RE_REPLY_EMAIL',
  'RE_REPLY_LINKEDIN',
  'WHATSAPP_MESSAGE_SENT',
  'WHATSAPP_REPLIED',
  'CAMPAIGN_ENDING'
] as const;

export let manageWebhooks = SlateTool.create(spec, {
  name: 'Manage Webhooks',
  key: 'manage_webhooks',
  description: `List, create, delete, or test campaign activity webhooks. Webhooks notify you of email opens, clicks, and replies.
- **list**: List all webhooks.
- **create**: Create a new webhook for a campaign.
- **delete**: Delete a webhook URL from a campaign.
- **test**: Send a test event to a webhook URL.`,
  tags: {
    destructive: true
  }
})
  .input(
    z.object({
      action: z.enum(['list', 'create', 'delete', 'test']).describe('Operation to perform'),
      webhookId: z
        .string()
        .optional()
        .describe('Webhook id from the list action (required for test)'),
      campaignId: z
        .string()
        .optional()
        .describe(
          'Advanced campaign ID, or ALL_CAMPAIGNS for all of them (required for create, delete)'
        ),
      url: z.string().optional().describe('Webhook URL (required for create, delete)'),
      events: z
        .array(z.enum(webhookEvents))
        .optional()
        .describe(
          'Events to watch, such as OPENED, CLICKED or MAIL_REPLIED (required for create)'
        )
    })
  )
  .output(
    z.object({
      webhooks: z
        .array(z.record(z.string(), z.unknown()))
        .optional()
        .describe('List of webhooks'),
      webhook: z.record(z.string(), z.unknown()).optional().describe('Webhook details'),
      success: z.boolean().describe('Whether the operation succeeded')
    })
  )
  .handleInvocation(async ctx => {
    let client = new EmeliaClient(ctx.auth.token);
    let { action, webhookId, campaignId, url, events } = ctx.input;

    if (action === 'list') {
      let webhooks = await client.listWebhooks();
      let webhookList = Array.isArray(webhooks) ? webhooks : [];
      return {
        output: { webhooks: webhookList, success: true },
        message: `Retrieved **${webhookList.length}** webhook(s).`
      };
    }

    if (action === 'create') {
      if (!campaignId) throw createApiServiceError('Campaign ID is required');
      if (!url) throw createApiServiceError('Webhook URL is required');
      if (!events?.length) throw createApiServiceError('At least one event is required');
      let webhook = await client.createWebhook({ campaignId, hookUrl: url, events });
      return {
        output: { webhook, success: true },
        message: `Created webhook for **${events.join(', ')}** events on campaign **${campaignId}**.`
      };
    }

    if (action === 'delete') {
      if (!campaignId) throw createApiServiceError('Campaign ID is required');
      if (!url) throw createApiServiceError('Webhook URL is required');
      await client.deleteWebhook({ campaignId, hookUrl: url });
      return {
        output: { success: true },
        message: `Deleted the webhook from campaign **${campaignId}**.`
      };
    }

    if (action === 'test') {
      if (!webhookId) throw createApiServiceError('Webhook ID is required');
      await client.testWebhook(webhookId);
      return {
        output: { success: true },
        message: `Sent test event to webhook **${webhookId}**.`
      };
    }

    throw createApiServiceError(`Unknown action: ${action}`);
  })
  .build();
