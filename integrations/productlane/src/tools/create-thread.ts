import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { notifyFor, painLevelInput, stateInput, stateOf, statusFor } from '../lib/threads';
import { spec } from '../spec';

export let createThread = SlateTool.create(spec, {
  name: 'Create Thread',
  key: 'create_thread',
  description: `Create a new feedback thread (insight) in Productlane. Threads capture customer feedback, support conversations, and feature requests. Each thread must be associated with a contact email and includes a pain level to indicate severity.`,
  instructions: [
    'painLevel is required and must be one of: UNKNOWN, LOW, MEDIUM, HIGH, URGENT.',
    'contactEmail is required — the contact will be created if it does not already exist.'
  ]
})
  .input(
    z.object({
      text: z.string().describe('Feedback text content'),
      painLevel: painLevelInput.describe('Severity/pain level of the feedback'),
      contactEmail: z.string().describe('Email address of the contact submitting feedback'),
      title: z.string().optional().describe('Thread title'),
      state: stateInput
        .optional()
        .describe(
          'Initial state (defaults to NEW). COMPLETED and SNOOZED cannot be set on creation; use update_thread afterwards.'
        ),
      origin: z
        .string()
        .optional()
        .describe(
          'Source of the feedback (e.g. api, slack, email, portal); defaults to api. custom is not supported.'
        ),
      contactName: z.string().optional().describe('Contact name'),
      assigneeId: z.string().optional().describe('Workspace member ID to assign'),
      projectId: z.string().optional().describe('Link to a project'),
      issueId: z.string().optional().describe('Link to an issue by ID from list_issues'),
      companyId: z.string().optional().describe('Link to a company'),
      notifySlack: z.boolean().optional().describe('Send Slack notification'),
      notifyEmail: z.boolean().optional().describe('Send email notification')
    })
  )
  .output(
    z.object({
      threadId: z.string().describe('ID of the created thread'),
      title: z.string().nullable().describe('Thread title'),
      state: z.string().describe('Thread state'),
      painLevel: z.string().describe('Pain level'),
      createdAt: z.string().describe('Creation timestamp')
    })
  )
  .handleInvocation(async ctx => {
    let { state } = ctx.input;
    if (state === 'COMPLETED' || state === 'SNOOZED') {
      throw createApiServiceError(
        `A thread cannot be created as ${state}. Create it first, then use update_thread.`
      );
    }

    let client = new Client({ token: ctx.auth.token });
    let result = await client.createThread({
      text: ctx.input.text,
      pain_level: ctx.input.painLevel,
      contact_email: ctx.input.contactEmail,
      contact_name: ctx.input.contactName,
      title: ctx.input.title,
      status: state && state !== 'NEW' ? statusFor(state) : undefined,
      origin: ctx.input.origin?.toLowerCase(),
      assignee_id: ctx.input.assigneeId,
      project_id: ctx.input.projectId,
      issue_id: ctx.input.issueId,
      company_id: ctx.input.companyId,
      notify: notifyFor(ctx.input.notifySlack, ctx.input.notifyEmail)
    });

    return {
      output: {
        threadId: result.id,
        title: result.title ?? null,
        state: stateOf(result),
        painLevel: result.pain_level,
        createdAt: result.created_at
      },
      message: `Created thread **${result.title || result.id}** (pain: ${result.pain_level}).`
    };
  })
  .build();
