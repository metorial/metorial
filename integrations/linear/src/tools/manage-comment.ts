import { SlateTool } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { clientIdInput } from '../lib/client-id';
import { commentRowSchema, mapCommentRow } from '../lib/comment-row';
import { linearServiceError } from '../lib/errors';
import { shownAuthorInputs } from '../lib/shown-author';
import { spec } from '../spec';

let commentOutputSchema = z.object({
  commentId: z.string().describe('Comment ID'),
  body: z.string().describe('Comment body in Markdown'),
  url: z.string().describe('URL to the comment'),
  authorId: z.string().nullable().describe('Author user ID'),
  authorName: z.string().nullable().describe('Author name'),
  authorEmail: z.string().nullable().describe('Author email'),
  issueId: z.string().describe('Parent issue ID'),
  issueIdentifier: z.string().describe('Parent issue identifier'),
  issueTitle: z.string().describe('Parent issue title'),
  createdAt: z.string(),
  updatedAt: z.string()
});

let mapCommentToOutput = (comment: any) => {
  let { authorId, authorName, authorEmail } = mapCommentRow(comment);
  return {
    commentId: comment.id,
    body: comment.body,
    url: comment.url,
    authorId,
    authorName,
    authorEmail,
    issueId: comment.issue?.id || '',
    issueIdentifier: comment.issue?.identifier || '',
    issueTitle: comment.issue?.title || '',
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt
  };
};

export let listCommentsTool = SlateTool.create(spec, {
  name: 'List Comments',
  key: 'list_comments',
  description: `Lists the comments on a Linear issue with their replies, newest first.`,
  instructions: [
    'Comments with the same "parentId" are replies in the thread which that comment opened. Threads have one level.',
    'A reply can come on an earlier page than the comment that opened its thread. Read all pages to have complete threads.'
  ],
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      issueId: z.string().describe('Issue ID (UUID or identifier like ENG-123)'),
      first: z
        .number()
        .optional()
        .describe('Number of comments to return (default: 50, max: 250)'),
      after: z.string().optional().describe('Pagination cursor')
    })
  )
  .output(
    z.object({
      comments: z.array(commentRowSchema),
      hasNextPage: z.boolean(),
      nextCursor: z.string().nullable()
    })
  )
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    let result = await client.listComments(ctx.input.issueId, {
      first: ctx.input.first,
      after: ctx.input.after
    });

    let comments = (result.nodes || []).map(mapCommentRow);

    return {
      output: {
        comments,
        hasNextPage: result.pageInfo?.hasNextPage || false,
        nextCursor: result.pageInfo?.endCursor || null
      },
      message: `Found **${comments.length}** comments`
    };
  })
  .build();

export let createCommentTool = SlateTool.create(spec, {
  name: 'Create Comment',
  key: 'create_comment',
  description: `Creates a new comment on a Linear issue. Supports Markdown formatting and @mentions using resource URLs.`,
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(
    z.object({
      id: clientIdInput('comment'),
      issueId: z.string().describe('Issue ID (UUID or identifier like ENG-123) to comment on'),
      body: z.string().describe('Comment body in Markdown'),
      parentId: z.string().optional().describe('Parent comment ID for threaded replies'),
      ...shownAuthorInputs
    })
  )
  .output(commentOutputSchema)
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);

    let input: Record<string, any> = {
      issueId: ctx.input.issueId,
      body: ctx.input.body
    };
    if (ctx.input.id) input.id = ctx.input.id;

    if (ctx.input.parentId) input.parentId = ctx.input.parentId;
    if (ctx.input.createAsUser !== undefined) input.createAsUser = ctx.input.createAsUser;
    if (ctx.input.displayIconUrl !== undefined)
      input.displayIconUrl = ctx.input.displayIconUrl;

    let result = await client.createComment(input);

    if (!result.success) {
      throw linearServiceError('Failed to create comment');
    }

    return {
      output: mapCommentToOutput(result.comment),
      message: `Added comment to issue **${result.comment.issue?.identifier || ctx.input.issueId}**`
    };
  })
  .build();

export let updateCommentTool = SlateTool.create(spec, {
  name: 'Update Comment',
  key: 'update_comment',
  description: `Updates an existing comment on a Linear issue.`,
  tags: {
    destructive: false,
    readOnly: false
  }
})
  .input(
    z.object({
      commentId: z.string().describe('Comment ID to update'),
      body: z.string().describe('New comment body in Markdown')
    })
  )
  .output(commentOutputSchema)
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);

    let result = await client.updateComment(ctx.input.commentId, {
      body: ctx.input.body
    });

    if (!result.success) {
      throw linearServiceError('Failed to update comment');
    }

    return {
      output: mapCommentToOutput(result.comment),
      message: `Updated comment on issue **${result.comment.issue?.identifier || 'unknown'}**`
    };
  })
  .build();

export let deleteCommentTool = SlateTool.create(spec, {
  name: 'Delete Comment',
  key: 'delete_comment',
  description: `Permanently deletes a comment from a Linear issue, and its replies if it opened a thread.`,
  tags: {
    destructive: true,
    readOnly: false
  }
})
  .input(
    z.object({
      commentId: z.string().describe('Comment ID to delete')
    })
  )
  .output(
    z.object({
      success: z.boolean()
    })
  )
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    let result = await client.deleteComment(ctx.input.commentId);

    return {
      output: { success: result.success },
      message: result.success
        ? `Deleted comment **${ctx.input.commentId}**`
        : `Failed to delete comment ${ctx.input.commentId}`
    };
  })
  .build();
