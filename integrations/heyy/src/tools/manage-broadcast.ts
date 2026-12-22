import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let broadcastOutput = {
  broadcastId: z.string().describe('Unique identifier of the broadcast campaign'),
  name: z.string().describe('Broadcast name'),
  workflowId: z.string().describe('Automation that sends the broadcast'),
  status: z
    .string()
    .describe(
      'Latest run status: scheduled, in_progress, completed, failed, or cancelled. not_started when it has never run.'
    ),
  isScheduled: z.boolean().optional().describe('Whether scheduled'),
  scheduledAt: z.string().nullable().optional().describe('Scheduled delivery time'),
  createdAt: z.string().optional().describe('When the broadcast was created'),
  updatedAt: z.string().optional().describe('When the broadcast was last updated')
};

let campaignStatus = (campaign: any): string =>
  campaign.latestExecution?.status ?? (campaign.scheduledAt ? 'scheduled' : 'not_started');

let mapCampaign = (campaign: any) => ({
  broadcastId: campaign.id as string,
  name: campaign.name as string,
  workflowId: campaign.automationId as string,
  status: campaignStatus(campaign),
  isScheduled: Boolean(campaign.scheduledAt),
  scheduledAt: campaign.scheduledAt ?? null,
  createdAt: campaign.createdAt,
  updatedAt: campaign.updatedAt
});

let toVariables = (variables: Array<{ name: string; value: string }> | undefined) =>
  variables && Object.fromEntries(variables.map(v => [v.name, v.value]));

let variablesInput = z
  .array(
    z.object({
      name: z.string().describe('Variable name'),
      value: z.string().describe('Variable value')
    })
  )
  .optional()
  .describe('Variables passed to the automation');

let unusedChannelId = z
  .string()
  .optional()
  .describe('Not used: broadcast campaigns belong to the workspace, not to a channel');

export let createBroadcastTool = SlateTool.create(spec, {
  name: 'Create Broadcast',
  key: 'create_broadcast',
  description: `Create a new broadcast campaign. An automation defines what is sent. You can schedule the campaign, set recurrence, and pass variables.`,
  instructions: [
    'A workflowId (automation ID) is required — use the List Workflows tool without a channelId to find it. The automation should be built to send campaign messages.',
    'Choose the message template inside the automation in Heyy.',
    'After creating a broadcast, add recipients and then start it.'
  ]
})
  .input(
    z.object({
      channelId: unusedChannelId,
      name: z.string().describe('Name of the broadcast'),
      workflowId: z.string().describe('Automation ID that sends the broadcast'),
      messageTemplateId: z
        .string()
        .optional()
        .describe('No longer supported: set the template in the automation instead'),
      isScheduled: z.boolean().optional().describe('Whether the broadcast is scheduled'),
      scheduledAt: z.string().optional().describe('ISO datetime for scheduled delivery'),
      isReoccurring: z.boolean().optional().describe('Whether the broadcast is recurring'),
      recurrenceRules: z.array(z.string()).optional().describe('Recurrence rules'),
      variables: variablesInput
    })
  )
  .output(z.object(broadcastOutput))
  .handleInvocation(async ctx => {
    let { name, workflowId, isScheduled, scheduledAt, isReoccurring, recurrenceRules } =
      ctx.input;
    if (ctx.input.messageTemplateId !== undefined) {
      throw createApiServiceError(
        'Heyy campaigns do not accept a message template. Select the template in the automation and omit messageTemplateId.'
      );
    }
    if (isScheduled === true && !scheduledAt) {
      throw createApiServiceError('Provide scheduledAt for a scheduled broadcast.');
    }
    if (isScheduled === false && scheduledAt) {
      throw createApiServiceError('Omit scheduledAt when isScheduled is false.');
    }
    if (isReoccurring === true && !recurrenceRules?.length) {
      throw createApiServiceError('Provide recurrenceRules for a recurring broadcast.');
    }
    if (isReoccurring === false && recurrenceRules?.length) {
      throw createApiServiceError('Omit recurrenceRules when isReoccurring is false.');
    }

    let client = new Client({ token: ctx.auth.token });
    let broadcast = mapCampaign(
      await client.createCampaign({
        name,
        automationId: workflowId,
        scheduledAt,
        recurrence: recurrenceRules?.length ? { rules: recurrenceRules } : undefined,
        variables: toVariables(ctx.input.variables)
      })
    );

    return {
      output: broadcast,
      message: `Created broadcast **${broadcast.name}** (${broadcast.broadcastId}) — status: **${broadcast.status}**.`
    };
  })
  .build();

export let listBroadcastsTool = SlateTool.create(spec, {
  name: 'List Broadcasts',
  key: 'list_broadcasts',
  description: `List all broadcast campaigns in the workspace. Returns IDs, names, latest run statuses, schedules, and the automation each one uses.`,
  tags: {
    readOnly: true
  }
})
  .input(z.object({ channelId: unusedChannelId }))
  .output(
    z.object({
      broadcasts: z
        .array(z.object(broadcastOutput))
        .describe('Broadcast campaigns in the workspace')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let broadcasts = (await client.listCampaigns()).map(mapCampaign);

    return {
      output: { broadcasts },
      message: `Found **${broadcasts.length}** broadcast(s) in the workspace.`
    };
  })
  .build();

export let startBroadcastTool = SlateTool.create(spec, {
  name: 'Start Broadcast',
  key: 'start_broadcast',
  description: `Start a previously created broadcast campaign. Once started, it begins sending messages to its recipients.`
})
  .input(
    z.object({
      channelId: unusedChannelId,
      broadcastId: z.string().describe('ID of the broadcast to start'),
      mediaId: z
        .string()
        .optional()
        .describe('No longer supported: set the media in the automation instead'),
      variables: variablesInput
    })
  )
  .output(
    z.object({
      broadcastId: z.string().describe('ID of the started broadcast'),
      status: z.string().describe('Latest run status')
    })
  )
  .handleInvocation(async ctx => {
    if (ctx.input.mediaId !== undefined) {
      throw createApiServiceError(
        'Heyy campaigns cannot be started with a media ID. Set the media in the automation, then start the broadcast without mediaId.'
      );
    }
    let client = new Client({ token: ctx.auth.token });
    let campaign = await client.startCampaign(ctx.input.broadcastId, {
      variables: toVariables(ctx.input.variables)
    });
    let status = campaignStatus(campaign);

    return {
      output: { broadcastId: campaign.id, status },
      message: `Started broadcast **${campaign.id}** — status: **${status}**.`
    };
  })
  .build();

export let addBroadcastRecipientsTool = SlateTool.create(spec, {
  name: 'Add Broadcast Recipients',
  key: 'add_broadcast_recipients',
  description: `Add contacts as recipients to a broadcast campaign. Provide an array of contact IDs to add to the campaign audience.`
})
  .input(
    z.object({
      channelId: unusedChannelId,
      broadcastId: z.string().describe('ID of the broadcast'),
      contactIds: z.array(z.string()).describe('Array of contact IDs to add as recipients')
    })
  )
  .output(
    z.object({
      recipients: z
        .array(
          z.object({
            recipientId: z.string().optional().describe('Not provided by Heyy'),
            contactId: z.string().describe('Contact ID'),
            status: z.string().optional().describe('Not provided by Heyy'),
            displayName: z.string().nullable().optional().describe('Contact name'),
            isSubscribed: z
              .boolean()
              .optional()
              .describe('Whether the contact is subscribed to messaging'),
            createdAt: z.string().optional().describe('Not provided by Heyy')
          })
        )
        .describe('Requested contacts that Heyy returned as recipients')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let result = await client.addCampaignRecipients(
      ctx.input.broadcastId,
      ctx.input.contactIds
    );

    let recipients = (Array.isArray(result) ? result : [])
      .filter((r: any) => ctx.input.contactIds.includes(r.contactId))
      .map((r: any) => ({
        contactId: r.contactId,
        displayName: r.displayName,
        isSubscribed: r.isSubscribed
      }));

    let missing = ctx.input.contactIds.filter(
      id => !recipients.some(recipient => recipient.contactId === id)
    );

    return {
      output: { recipients },
      message: `Added **${recipients.length}** recipient(s) to broadcast **${ctx.input.broadcastId}**.${
        missing.length ? ` Not confirmed by Heyy: ${missing.join(', ')}.` : ''
      }`
    };
  })
  .build();
