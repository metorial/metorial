import { z } from 'zod';

/** A comment as every tool returns it, with what a thread needs. */
export let commentRowSchema = z.object({
  commentId: z.string().describe('Comment ID'),
  body: z.string().describe('Comment body in Markdown'),
  url: z.string().describe('URL to the comment'),
  authorId: z.string().nullable().describe('Author user ID'),
  authorName: z.string().nullable().describe('Author name'),
  authorEmail: z.string().nullable().describe('Author email'),
  parentId: z
    .string()
    .nullable()
    .describe('Comment that opened the thread; null when this one did'),
  authorAvatarUrl: z.string().nullable().describe('Author avatar image URL'),
  isExternalAuthor: z
    .boolean()
    .describe('Whether an integration or somebody outside Linear wrote it; authorId is null'),
  editedAt: z.string().nullable().describe('When the author last edited the text'),
  resolvedAt: z
    .string()
    .nullable()
    .describe('When the thread was resolved; only on the comment that opened it'),
  resolvedById: z.string().nullable().describe('User ID of who resolved the thread'),
  quotedText: z
    .string()
    .nullable()
    .describe('Passage of the issue description which the comment is about'),
  createdAt: z.string(),
  updatedAt: z.string()
});

export let mapCommentRow = (comment: any): z.infer<typeof commentRowSchema> => {
  let { user, externalUser, botActor } = comment;
  // Whom an app wrote for comes before the user of the app itself.
  let writtenFor = externalUser ?? (botActor?.userDisplayName ? botActor : undefined);
  return {
    commentId: comment.id,
    body: comment.body,
    url: comment.url,
    authorId: user?.id || null,
    authorName:
      writtenFor?.displayName ||
      writtenFor?.userDisplayName ||
      user?.displayName ||
      user?.name ||
      botActor?.name ||
      null,
    authorEmail: user?.email || null,
    parentId: comment.parentId || null,
    authorAvatarUrl: (writtenFor ?? user ?? botActor)?.avatarUrl || null,
    isExternalAuthor: !user && Boolean(externalUser || botActor),
    editedAt: comment.editedAt || null,
    resolvedAt: comment.resolvedAt || null,
    resolvedById: comment.resolvingUser?.id || null,
    quotedText: comment.quotedText || null,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt
  };
};
