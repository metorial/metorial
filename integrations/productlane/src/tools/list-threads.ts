import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { nextCursorOutput, pageInput, pageParams, pageResult } from '../lib/pagination';
import { stateInput, stateOf, statusFor } from '../lib/threads';
import { spec } from '../spec';

let threadSummarySchema = z.object({
  threadId: z.string().describe('Unique ID of the thread'),
  title: z.string().nullable().describe('Thread title'),
  text: z.string().describe('Thread body (HTML)'),
  painLevel: z.string().describe('Pain level: UNKNOWN, LOW, MEDIUM, HIGH, or URGENT'),
  state: z
    .string()
    .describe(
      'Thread state: NEW, UNSNOOZED (open), SNOOZED, or PROCESSED (done, including completed)'
    ),
  status: z.string().describe('Thread status: open, snoozed, or done'),
  origin: z.string().describe('Source of the thread'),
  contactId: z.string().nullable().describe('Associated contact ID'),
  companyId: z.string().nullable().describe('Associated company ID'),
  assigneeId: z.string().nullable().describe('Assigned workspace member ID'),
  createdAt: z.string().describe('Creation timestamp'),
  updatedAt: z.string().describe('Last updated timestamp')
});

export let listThreads = SlateTool.create(spec, {
  name: 'List Threads',
  key: 'list_threads',
  description: `List feedback threads (insights) in your Productlane workspace. Threads represent feedback items or conversations from customers. Supports filtering by state, linked issue, or project, and cursor pagination.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      state: stateInput
        .optional()
        .describe(
          'Filter by state. UNSNOOZED matches all open threads; PROCESSED and COMPLETED both match all done threads.'
        ),
      issueId: z.string().optional().describe('Filter by issue ID from list_issues'),
      projectId: z.string().optional().describe('Filter by project ID from list_projects'),
      ...pageInput
    })
  )
  .output(
    z.object({
      threads: z.array(threadSummarySchema).describe('List of threads'),
      hasMore: z.boolean().describe('Whether more results are available'),
      count: z.number().describe('Number of threads on this page'),
      nextCursor: nextCursorOutput
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let { state } = ctx.input;
    let result = await client.listThreads({
      ...pageParams(ctx.input),
      status: state && statusFor(state),
      tab: state === 'NEW' ? 'new' : undefined,
      issue_id: ctx.input.issueId,
      project_id: ctx.input.projectId
    });

    let threads = result.data.map((t: any) => ({
      threadId: t.id,
      title: t.title ?? null,
      text: t.text,
      painLevel: t.pain_level,
      state: stateOf(t),
      status: t.status,
      origin: t.origin,
      contactId: t.contact?.id ?? null,
      companyId: t.company?.id ?? null,
      assigneeId: t.assignee?.id ?? null,
      createdAt: t.created_at,
      updatedAt: t.updated_at
    }));

    return {
      output: { threads, count: threads.length, ...pageResult(result) },
      message: `Found **${threads.length}** threads.${result.page.has_more ? ' More results are available.' : ''}`
    };
  })
  .build();
