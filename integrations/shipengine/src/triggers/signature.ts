import { createPublicKey, type KeyObject, verify } from 'node:crypto';
import { createApiServiceError } from 'slates';
import { z } from 'zod';

export const keyIdSchema = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/);
const jwkSchema = z.object({
  kid: keyIdSchema,
  kty: z.literal('RSA'),
  n: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .max(2048),
  e: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .max(32)
});
let cache: { expiresAt: number; keys: Map<string, KeyObject> } | undefined;
let refresh: Promise<NonNullable<typeof cache>> | undefined;
let refreshAllowedAt = 0;
const refreshCooldownMs = 30_000;

const loadKeys = async () => {
  const response = await fetch('https://api.shipengine.com/jwks', {
    redirect: 'error',
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw createApiServiceError('ShipEngine signing keys are unavailable.');
  const { keys: raw } = z
    .object({ keys: z.array(z.unknown()).max(100) })
    .parse(await response.json());
  const keys = new Map<string, KeyObject>();
  for (const value of raw) {
    const jwk = jwkSchema.safeParse(value);
    if (!jwk.success) continue; // The public JWKS can also advertise non-RSA keys.
    const { kid, ...key } = jwk.data;
    if (keys.has(kid))
      throw createApiServiceError('ShipEngine returned duplicate signing key IDs.');
    keys.set(kid, createPublicKey({ key, format: 'jwk' }));
  }
  if (!keys.size)
    throw createApiServiceError('ShipEngine did not return any usable signing keys.');
  return { expiresAt: Date.now() + 3_600_000, keys };
};

export const verifyTrackingSignature = async (
  kid: string,
  timestamp: string,
  body: Uint8Array,
  signature: Buffer
) => {
  let key = cache && cache.expiresAt > Date.now() ? cache.keys.get(kid) : undefined;
  if (!key) {
    // https://docs.shipstation.com/apis/shipengine/docs/guides/webhooks — refresh for rotation
    // without replacing usable cached keys on failure or letting misses fan out.
    if (!refresh && Date.now() < refreshAllowedAt)
      throw createApiServiceError('ShipEngine signing key lookup is cooling down.');
    refresh ??= loadKeys()
      .then(fresh => {
        cache = fresh;
        return fresh;
      })
      .finally(() => {
        refreshAllowedAt = Date.now() + refreshCooldownMs;
        refresh = undefined;
      });
    try {
      key = (await refresh).keys.get(kid);
    } catch {
      throw createApiServiceError('ShipEngine signing keys could not be refreshed.');
    }
  }
  return Boolean(
    key &&
      verify('RSA-SHA256', Buffer.concat([Buffer.from(`${timestamp}.`), body]), key, signature)
  );
};
