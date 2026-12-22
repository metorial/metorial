import { createHash } from 'node:crypto';
import { z } from 'zod';

export const decodeWebhookSecret = (secret: string) => Buffer.from(secret.slice(6), 'base64');

export const webhookSecretSchema = z
  .string()
  .trim()
  .max(512)
  .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
  .refine(secret => {
    const raw = decodeWebhookSecret(secret);
    const canonical = raw.toString('base64');
    const encoded = secret.slice(6);
    return (
      raw.length > 0 && (canonical === encoded || canonical.replace(/=+$/, '') === encoded)
    );
  })
  .meta({
    title: 'Moz webhook signing secret',
    description: 'The whsec_ signing secret issued by Moz for this specific receiving URL.'
  });

export const webhookRoutingIdSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const webhookRoutingTokenSchema = webhookRoutingIdSchema.meta({
  title: 'Private webhook pairing token',
  description:
    'Generate 32 random bytes as lowercase hex. Use the same token only for this webhook setup and its intended Moz Local Enterprise connection.'
});

// Moz signs the delivery but does not include a recipient account ID. This
// separately provisioned pairing token ties a verified endpoint to its
// intended connection without depending on whichever signing key is current.
export const deriveWebhookRoutingId = (pairingToken: string) =>
  createHash('sha256')
    .update('moz-local-webhook-routing:')
    .update(Buffer.from(pairingToken, 'hex'))
    .digest('hex');
