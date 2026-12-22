import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { notifyFor, painLevelInput } from '../lib/threads';
import { spec } from '../spec';

export let createPortalFeedback = SlateTool.create(spec, {
  name: 'Create Portal Feedback',
  key: 'create_portal_feedback',
  description:
    'Record customer feedback as a new thread with portal origin, optionally linked to a project.'
})
  .input(
    z.object({
      workspaceId: z
        .string()
        .optional()
        .describe('Optional. Must match the workspace of the API key.'),
      text: z.string().min(1).describe('Customer feedback text'),
      painLevel: painLevelInput.describe('Severity of the feedback'),
      email: z.email().describe('Email address of the customer submitting feedback'),
      projectId: z.string().optional().describe('Portal project ID from list_projects'),
      notify: z
        .object({
          slack: z.boolean().optional().describe('Notify through Slack'),
          email: z.boolean().optional().describe('Notify through email')
        })
        .optional()
        .describe('Notification preferences for the feedback')
    })
  )
  .output(
    z.object({
      submitted: z.boolean().describe('Whether Productlane accepted the submission'),
      workspaceId: z.string().describe('Workspace receiving the feedback'),
      response: z.unknown().describe('Thread created by Productlane')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let workspaceId = await client.workspaceId(ctx.input.workspaceId);
    let response = await client.createThread({
      text: ctx.input.text,
      pain_level: ctx.input.painLevel,
      contact_email: ctx.input.email,
      project_id: ctx.input.projectId,
      origin: 'portal',
      notify: notifyFor(ctx.input.notify?.slack, ctx.input.notify?.email)
    });

    return {
      output: { submitted: true, workspaceId, response },
      message: `Submitted customer feedback to workspace ${workspaceId}.`
    };
  })
  .build();
