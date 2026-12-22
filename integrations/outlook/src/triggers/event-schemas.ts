import { createHash } from 'node:crypto';
import { z } from 'zod';

export let identitySchema = z.object({ id: z.string().regex(/^[A-Za-z0-9_+=-]{1,512}$/) });
let messageId = z.string().min(1).max(2048);
let senderSchema = z.object({
  emailAddress: z.object({ name: z.string().nullish(), address: z.string().nullish() })
});

export let deltaMessageSchema = z.object({
  id: messageId,
  '@removed': z.object({ reason: z.string().optional() }).optional(),
  '@odata.etag': z.string().optional(),
  changeKey: z.string().nullish(),
  lastModifiedDateTime: z.iso.datetime({ offset: true }).nullish(),
  conversationId: z.string().nullish(),
  subject: z.string().nullish(),
  sender: senderSchema.nullish(),
  isRead: z.union([z.boolean(), z.enum(['true', 'false'])]).nullish(),
  receivedDateTime: z.iso.datetime({ offset: true }).nullish(),
  webLink: z.string().nullish()
});

export let inboxOutputSchema = z.object({
  mailboxId: identitySchema.shape.id,
  folderId: identitySchema.shape.id,
  messageId,
  conversationId: z.string().nullish(),
  subject: z.string().nullish(),
  sender: senderSchema.nullish(),
  isRead: z.boolean().nullish(),
  receivedDateTime: z.iso.datetime({ offset: true }).nullish(),
  lastModifiedDateTime: z.iso.datetime({ offset: true }).nullish(),
  webLink: z.string().nullish(),
  removalReason: z.string().optional()
});

export let inboxEventSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['message.changed', 'message.removed']),
  message: inboxOutputSchema
});

export function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

const recentReadLimit = 1024;
let readRevisionSchema = z.tuple([
  z.string().regex(/^[0-9a-f]{64}$/),
  z.boolean(),
  z.number().int().positive()
]);
export let readHistorySchema = z.array(readRevisionSchema).max(recentReadLimit).default([]);
export type ReadHistory = Map<string, z.infer<typeof readRevisionSchema>>;

function observeReadRevision(
  history: ReadHistory,
  revisionId: string,
  pageKey: string,
  isRead?: boolean | null
) {
  let prior = history.get(revisionId);
  if (typeof isRead !== 'boolean') return prior ? null : revisionId;
  // Graph can replay the same revision, but reading or unreading it may not change its ETag.
  let sameRead = prior?.[1] === isRead;
  let occurrence = (prior?.[2] ?? 0) + (sameRead ? 0 : 1);
  history.delete(revisionId);
  history.set(revisionId, [revisionId, isRead, occurrence]);
  if (history.size > recentReadLimit) {
    let oldest = history.keys().next().value;
    if (oldest !== undefined) history.delete(oldest);
  }
  return sameRead ? null : digest(JSON.stringify([revisionId, pageKey, isRead, occurrence]));
}

export function inboxEvent(
  mailboxId: string,
  folderId: string,
  item: z.infer<typeof deltaMessageSchema>,
  readHistory: ReadHistory,
  pageKey: string
): z.infer<typeof inboxEventSchema> | null {
  const type = item['@removed'] ? 'message.removed' : 'message.changed';
  let message = {
    mailboxId,
    folderId,
    messageId: item.id,
    conversationId: item.conversationId,
    subject: item.subject,
    sender: item.sender,
    isRead: typeof item.isRead === 'string' ? item.isRead === 'true' : item.isRead,
    receivedDateTime: item.receivedDateTime,
    lastModifiedDateTime: item.lastModifiedDateTime,
    webLink: item.webLink,
    removalReason: item['@removed']?.reason
  };
  let { isRead, ...revisionFields } = message;
  let revision = item['@removed']
    ? null
    : item.changeKey ||
      item['@odata.etag'] ||
      item.lastModifiedDateTime ||
      JSON.stringify(revisionFields);
  let revisionId = digest(JSON.stringify([mailboxId, folderId, item.id, revision]));
  let eventKey = item['@removed']
    ? revisionId
    : observeReadRevision(readHistory, revisionId, pageKey, isRead);
  if (eventKey === null) return null;
  let id = `${type}:${eventKey}`;
  return { id, type, message };
}
