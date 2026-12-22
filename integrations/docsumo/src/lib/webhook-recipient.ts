import { createHmac } from 'node:crypto';

// Docsumo shares user IDs but not API keys between modes:
// https://support.docsumo.com/docs/adding-a-document-type
// This identifier cannot authorize a request. The delivery secret is independent.
export const webhookRecipientId = (token: string, userId: string) =>
  createHmac('sha256', token)
    .update(JSON.stringify(['docsumo webhook recipient v1', userId]))
    .digest('hex');
