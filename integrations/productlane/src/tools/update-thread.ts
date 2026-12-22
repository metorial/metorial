import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { notifyFor, painLevelInput, stateInput, stateOf, statusFor } from '../lib/threads';
import { spec } from '../spec';

export let updateThread = SlateTool.create(spec, {
  name: 'Update Thread',
  key: 'update_thread',
  description: `Update an existing feedback thread. You can change the title, text, pain level, state, assignee, linked project, tags, or other properties. Only provided fields will be updated.`,
  instructions: [
    'Set assigneeId to null to unassign the thread.',
    'tagIds replaces all existing tags on the thread.',
    'SNOOZED requires snoozedUntil.'
  ]
})
  .input(
    z.object({
      threadId: z.string().describe('ID of the thread to update'),
      text: z.string().optional().describe('Updated feedback text'),
      title: z.string().optional().describe('Updated title'),
      painLevel: painLevelInput.optional().describe('Updated pain level'),
      state: stateInput
        .optional()
        .describe(
          'Updated state. NEW and UNSNOOZED both reopen the thread; a thread that already left the new inbox does not return to it.'
        ),
      snoozedUntil: z
        .string()
        .optional()
        .describe('When to unsnooze (ISO 8601 date-time); only and always with state SNOOZED'),
      assigneeId: z
        .string()
        .nullable()
        .optional()
        .describe('Workspace member ID to assign, or null to unassign'),
      projectId: z.string().optional().describe('Link to a project'),
      contactId: z.string().optional().describe('Update associated contact'),
      companyId: z.string().optional().describe('Update associated company'),
      tagIds: z.array(z.string()).optional().describe('Replace tags with these tag IDs'),
      notifySlack: z.boolean().optional().describe('Send Slack notification'),
      notifyEmail: z.boolean().optional().describe('Send email notification')
    })
  )
  .output(
    z.object({
      threadId: z.string().describe('ID of the updated thread'),
      title: z.string().nullable().describe('Thread title'),
      state: z.string().describe('Thread state'),
      painLevel: z.string().describe('Pain level'),
      updatedAt: z.string().describe('Last updated timestamp')
    })
  )
  .handleInvocation(async ctx => {
    let { threadId, state, snoozedUntil } = ctx.input;
    if (state === 'SNOOZED' && !snoozedUntil) {
      throw createApiServiceError('snoozedUntil is required to snooze a thread.');
    }
    if (snoozedUntil && state !== 'SNOOZED') {
      throw createApiServiceError('snoozedUntil can only be used with state SNOOZED.');
    }

    let client = new Client({ token: ctx.auth.token });
    let result = await client.updateThread(threadId, {
      text: ctx.input.text,
      title: ctx.input.title,
      pain_level: ctx.input.painLevel,
      status: state && statusFor(state),
      snoozed_until: snoozedUntil,
      closed_loop: state === 'COMPLETED' ? true : undefined,
      assignee_id: ctx.input.assigneeId,
      project_id: ctx.input.projectId,
      contact_id: ctx.input.contactId,
      company_id: ctx.input.companyId,
      tag_ids: ctx.input.tagIds,
      notify: notifyFor(ctx.input.notifySlack, ctx.input.notifyEmail)
    });
    let newState = stateOf(result);

    return {
      output: {
        threadId: result.id,
        title: result.title ?? null,
        state: newState,
        painLevel: result.pain_level,
        updatedAt: result.updated_at
      },
      message: `Updated thread **${result.title || result.id}** (state: ${newState}).`
    };
  })
  .build();
