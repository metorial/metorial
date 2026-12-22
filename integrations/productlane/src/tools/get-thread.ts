import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { stateOf } from '../lib/threads';
import { spec } from '../spec';

let tagSchema = z.object({
  tagId: z.string().describe('Tag ID'),
  name: z.string().describe('Tag name'),
  color: z.string().nullable().describe('Tag color')
});

export let getThread = SlateTool.create(spec, {
  name: 'Get Thread',
  key: 'get_thread',
  description: `Retrieve detailed information about a specific feedback thread, including contact, company, assignee, tags, and optionally the full conversation history.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      threadId: z.string().describe('ID of the thread to retrieve'),
      includeConversation: z
        .boolean()
        .optional()
        .describe('Include the full conversation history')
    })
  )
  .output(
    z.object({
      threadId: z.string().describe('Unique ID of the thread'),
      title: z.string().nullable().describe('Thread title'),
      text: z.string().describe('Thread body (HTML)'),
      painLevel: z.string().describe('Pain level'),
      state: z.string().describe('NEW, UNSNOOZED (open), SNOOZED, or PROCESSED (done)'),
      status: z.string().describe('Thread status: open, snoozed, or done'),
      origin: z.string().describe('Source of the thread'),
      contactId: z.string().nullable().describe('Associated contact ID'),
      contactEmail: z.string().nullable().describe('Contact email'),
      contactName: z.string().nullable().describe('Contact name'),
      companyId: z.string().nullable().describe('Associated company ID'),
      companyName: z.string().nullable().describe('Associated company name'),
      assigneeId: z.string().nullable().describe('Assigned member ID'),
      assigneeName: z.string().nullable().describe('Assigned member name'),
      tags: z.array(tagSchema).describe('Tags applied to the thread'),
      conversation: z
        .array(z.any())
        .optional()
        .describe('Full conversation history (when requested)'),
      comments: z.array(z.any()).optional().describe('Internal comments (when requested)'),
      createdAt: z.string().describe('Creation timestamp'),
      updatedAt: z.string().describe('Last updated timestamp')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let t = await client.getThread(ctx.input.threadId, ctx.input.includeConversation);

    let tags = (t.tags ?? []).map((tag: any) => ({
      tagId: tag.id,
      name: tag.name,
      color: tag.color ?? null
    }));
    let state = stateOf(t);

    return {
      output: {
        threadId: t.id,
        title: t.title ?? null,
        text: t.text,
        painLevel: t.pain_level,
        state,
        status: t.status,
        origin: t.origin,
        contactId: t.contact?.id ?? null,
        contactEmail: t.contact?.email ?? null,
        contactName: t.contact?.name ?? null,
        companyId: t.company?.id ?? null,
        companyName: t.company?.name ?? null,
        assigneeId: t.assignee?.id ?? null,
        assigneeName: t.assignee?.name ?? null,
        tags,
        conversation: t.messages,
        comments: t.comments,
        createdAt: t.created_at,
        updatedAt: t.updated_at
      },
      message: `Retrieved thread **${t.title || t.id}** (state: ${state}, pain: ${t.pain_level}).`
    };
  })
  .build();
