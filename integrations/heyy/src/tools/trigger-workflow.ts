import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

export let listWorkflowsTool = SlateTool.create(spec, {
  name: 'List Workflows',
  key: 'list_workflows',
  description: `List automation workflows, optionally only those whose trigger is set to a specific channel. Returns workflow IDs, names, and statuses for triggering automations or creating broadcasts.`,
  instructions: [
    'Workflows whose trigger has no channel are left out when channelId is set. Omit channelId to see every workflow.'
  ],
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      channelId: z
        .string()
        .optional()
        .describe(
          'Only list workflows whose trigger is set to this channel. Omit to list every workflow.'
        )
    })
  )
  .output(
    z.object({
      workflows: z
        .array(
          z.object({
            workflowId: z.string().describe('Unique identifier of the workflow'),
            name: z.string().optional().describe('Workflow name'),
            status: z
              .string()
              .optional()
              .describe('Workflow status: draft, active, or paused'),
            createdAt: z.string().optional().describe('When the workflow was created'),
            updatedAt: z.string().optional().describe('When the workflow was last updated')
          })
        )
        .describe('List of workflows'),
      otherWorkflowCount: z
        .number()
        .optional()
        .describe(
          'With channelId: how many other workflows were left out because their trigger is not set to that channel'
        )
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let { channelId } = ctx.input;
    if (channelId !== undefined && !/^[\w-]+$/.test(channelId)) {
      throw createApiServiceError('Invalid channel ID. Use List Channels to find it.');
    }
    let all = await client.listAutomations();
    let automations =
      channelId === undefined
        ? all
        : await client.listAutomations(
            `or(equals(activeVersionTriggerParametersChannelId, '${channelId}'), equals(latestVersionTriggerParametersChannelId, '${channelId}'))`
          );
    let workflows = automations.map(w => ({
      workflowId: w.id,
      name: w.name,
      status: w.status,
      createdAt: w.createdAt,
      updatedAt: w.updatedAt
    }));
    let otherWorkflowCount =
      channelId === undefined
        ? undefined
        : all.filter(w => !automations.some(match => match.id === w.id)).length;

    return {
      output: { workflows, otherWorkflowCount },
      message: `Found **${workflows.length}** workflow(s).${
        otherWorkflowCount
          ? ` **${otherWorkflowCount}** more are not tied to this channel; omit channelId to see them.`
          : ''
      }`
    };
  })
  .build();

export let triggerWorkflowTool = SlateTool.create(spec, {
  name: 'Trigger Workflow',
  key: 'trigger_workflow',
  description: `Trigger an automation workflow for the contact with a specific phone number. The automation's own settings decide the channel. Optionally provide variables and schedule the execution for a future time.`,
  instructions: [
    'Use the List Workflows tool without a channelId to find available workflow IDs.',
    'The phone number must belong to an existing contact; use Create Contact first if needed.'
  ]
})
  .input(
    z.object({
      channelId: z
        .string()
        .optional()
        .describe('Not used: the automation trigger decides the channel'),
      workflowId: z.string().describe('ID of the workflow to trigger'),
      phoneNumber: z
        .string()
        .describe('Phone number of an existing contact, with country code'),
      variables: z
        .array(
          z.object({
            name: z.string().describe('Variable name'),
            value: z.string().describe('Variable value')
          })
        )
        .optional()
        .describe('Variables to pass to the workflow'),
      scheduledAt: z
        .string()
        .optional()
        .describe('ISO datetime to schedule the workflow execution')
    })
  )
  .output(
    z.object({
      triggered: z.boolean().describe('Whether the workflow was successfully triggered'),
      workflowId: z.string().describe('ID of the triggered workflow'),
      phoneNumber: z.string().describe('Phone number the workflow was triggered for'),
      contactId: z.string().optional().describe('Contact the workflow was triggered for')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let digits = (value: unknown) => String(value ?? '').replace(/\D/g, '');
    let wanted = digits(ctx.input.phoneNumber);
    if (!wanted) throw createApiServiceError('Provide a phone number.');

    let found = await client.searchContacts({
      search: wanted,
      pagination: { page: 0, limit: 100 }
    });
    if ((found.pagination?.total ?? 0) > found.data.length) {
      throw createApiServiceError(
        'Too many contacts resemble this phone number to identify one. Use the full number with its country code.'
      );
    }
    let matches = found.data.filter(
      contact =>
        digits(contact.phoneNumber) === wanted ||
        contact.handles?.some(
          (handle: any) =>
            ['phone_number', 'whatsapp'].includes(handle.type) &&
            digits(handle.value) === wanted
        )
    );
    if (matches.length !== 1) {
      throw createApiServiceError(
        matches.length
          ? 'Several contacts have this phone number. Remove the duplicate in Heyy and try again.'
          : 'No contact has this phone number. Create the contact first, using the number with its country code.'
      );
    }

    let contactId: string = matches[0].id;
    await client.triggerAutomation(ctx.input.workflowId, {
      contactId,
      variables:
        ctx.input.variables &&
        Object.fromEntries(ctx.input.variables.map(v => [v.name, v.value])),
      scheduledAt: ctx.input.scheduledAt
    });

    return {
      output: {
        triggered: true,
        workflowId: ctx.input.workflowId,
        phoneNumber: ctx.input.phoneNumber,
        contactId
      },
      message: `Triggered workflow **${ctx.input.workflowId}** for **${ctx.input.phoneNumber}**.`
    };
  })
  .build();
