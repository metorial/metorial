import { createPublicKey, type KeyObject, verify } from 'node:crypto';
import { buildApiServiceError, createApiServiceError } from 'slates';
import { z } from 'zod';

// Published in the Instructure HTTPS delivery setup guide. Never use key or
// certificate locations supplied by the incoming JWT.
export const KEY_SET_URL = 'https://8axpcl50e4.execute-api.us-east-1.amazonaws.com/main/jwks';
const value = z.string().regex(/^[A-Za-z0-9_-]+$/);
const keySet = z.object({
  keys: z
    .array(
      z.object({
        kid: z.string().min(1).max(256),
        kty: z.literal('RSA'),
        n: value,
        e: value,
        alg: z.literal('RS256').optional(),
        use: z.literal('sig').optional()
      })
    )
    .min(1)
    .max(12)
});
const headerSchema = z.object({
  alg: z.literal('RS256'),
  kid: z.string().min(1).max(256),
  crit: z.never().optional()
});
const reader = new TextDecoder('utf-8', { fatal: true });

let cache: { until: number; keys: Map<string, KeyObject> } | undefined;
let loading: Promise<Map<string, KeyObject>> | undefined;

const loadKeys = async () => {
  try {
    const response = await fetch(KEY_SET_URL, {
      redirect: 'error',
      signal: AbortSignal.timeout(3_000)
    });
    if (!response.ok)
      throw createApiServiceError('Canvas signing keys are temporarily unavailable.', {
        upstreamStatus: response.status
      });
    const result = keySet.safeParse(await response.json());
    if (!result.success)
      throw createApiServiceError('Canvas returned an invalid signing key set.');
    const keys = new Map<string, KeyObject>();
    for (const { kid, n, e } of result.data.keys) {
      if (keys.has(kid))
        throw createApiServiceError('Canvas returned duplicate signing key IDs.');
      keys.set(kid, createPublicKey({ format: 'jwk', key: { kty: 'RSA', n, e } }));
    }
    cache = { until: Date.now() + 60 * 60_000, keys };
    return keys;
  } catch (error) {
    throw buildApiServiceError(error, {
      providerLabel: 'Canvas',
      reason: 'canvas_live_events_key_service'
    });
  }
};

const keys = () => {
  if (cache && cache.until > Date.now()) return Promise.resolve(cache.keys);
  loading ??= loadKeys().finally(() => {
    loading = undefined;
  });
  return loading;
};

const readJson = (encoded: string): unknown =>
  JSON.parse(reader.decode(Buffer.from(encoded, 'base64url')));

export async function verifyCanvasEvent(
  token: string
): Promise<
  | { ok: true; claims: unknown }
  | { ok: false; reason: 'signature_malformed' | 'signature_invalid' | 'body_invalid' }
> {
  const [header, claims, signature, extra] = token.split('.');
  if (
    !header ||
    !claims ||
    !signature ||
    extra !== undefined ||
    header.length > 1024 ||
    signature.length > 1024 ||
    !value.safeParse(header).success ||
    !value.safeParse(claims).success ||
    !value.safeParse(signature).success
  ) {
    return { ok: false, reason: 'signature_malformed' };
  }
  let encodedHeader: unknown;
  try {
    encodedHeader = readJson(header);
  } catch {
    return { ok: false, reason: 'signature_malformed' };
  }
  const parsed = headerSchema.safeParse(encodedHeader);
  if (!parsed.success) return { ok: false, reason: 'signature_malformed' };
  const key = (await keys()).get(parsed.data.kid);
  if (
    !key ||
    !verify(
      'RSA-SHA256',
      Buffer.from(`${header}.${claims}`, 'ascii'),
      key,
      Buffer.from(signature, 'base64url')
    )
  ) {
    return { ok: false, reason: 'signature_invalid' };
  }
  try {
    return { ok: true, claims: readJson(claims) };
  } catch {
    return { ok: false, reason: 'body_invalid' };
  }
}
