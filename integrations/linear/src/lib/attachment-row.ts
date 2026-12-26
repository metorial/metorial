import { z } from 'zod';

export let attachmentRowSchema = z.object({
  attachmentId: z.string(),
  url: z.string(),
  title: z.string(),
  subtitle: z.string().nullable(),
  sourceType: z.string().nullable().describe('Like github, slack or oauthClient'),
  metadata: z.record(z.string(), z.unknown()).describe('Details supplied by the source'),
  creatorId: z.string().nullable(),
  creatorName: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
});

export let mapAttachmentRow = (attachment: any): z.infer<typeof attachmentRowSchema> => ({
  attachmentId: attachment.id,
  url: attachment.url,
  title: attachment.title,
  subtitle: attachment.subtitle || null,
  sourceType: attachment.sourceType || null,
  metadata: attachment.metadata ?? {},
  creatorId: attachment.creator?.id || null,
  creatorName: attachment.creator?.displayName || attachment.creator?.name || null,
  createdAt: attachment.createdAt,
  updatedAt: attachment.updatedAt
});
