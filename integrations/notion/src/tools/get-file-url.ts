import { createApiServiceError, getFileUrlTool } from 'slates';
import { z } from 'zod';
import { getAttachment, getLinkRefreshTime } from '../lib/attachments';
import { NotionClient } from '../lib/client';
import { spec } from '../spec';

let referenceSchema = z.object({ attachmentId: z.string() });

export let getFileUrl = getFileUrlTool(spec, async ctx => {
  let reference = referenceSchema.safeParse(ctx.input.reference);
  if (!reference.success) {
    throw createApiServiceError('The file reference is invalid. Request the file again.');
  }

  let client = new NotionClient({ token: ctx.auth.token });
  let attachment = await getAttachment(client, reference.data.attachmentId);
  return { url: attachment.url, expiresAt: getLinkRefreshTime(attachment) };
});
