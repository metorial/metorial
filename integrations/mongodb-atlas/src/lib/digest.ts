import { createHash, randomBytes } from 'node:crypto';
import { atlasServiceError } from './errors';

// HTTP Digest Authentication helper for MongoDB Atlas API Keys
// Implements RFC 2617 Digest Access Authentication

let md5 = (input: string) => createHash('md5').update(input, 'utf8').digest('hex');
let quote = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

export interface DigestChallenge {
  realm: string;
  nonce: string;
  qop?: string;
  opaque?: string;
  algorithm?: string;
}

export let parseDigestChallenge = (header: string): DigestChallenge | null => {
  if (!header.toLowerCase().startsWith('digest ')) {
    return null;
  }

  let params: Record<string, string> = {};
  let rest = header.substring(7);
  let regex = /(\w+)=(?:"([^"]*)"|([^,\s]+))/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(rest)) !== null) {
    params[match[1]!] = match[2] ?? match[3] ?? '';
  }

  if (!params.realm || !params.nonce) {
    return null;
  }

  return {
    realm: params.realm,
    nonce: params.nonce,
    qop: params.qop,
    opaque: params.opaque,
    algorithm: params.algorithm
  };
};

export let buildDigestHeader = (
  method: string,
  uri: string,
  username: string,
  password: string,
  challenge: DigestChallenge
): string => {
  if (challenge.algorithm && challenge.algorithm.toLowerCase() !== 'md5') {
    throw atlasServiceError('Unsupported digest algorithm.');
  }
  if (
    challenge.qop !== undefined &&
    !challenge.qop.split(',').some(option => option.trim().toLowerCase() === 'auth')
  ) {
    throw atlasServiceError('Unsupported digest quality of protection.');
  }

  let ncStr = '00000001';
  let cnonce = randomBytes(16).toString('hex');

  let ha1 = md5(`${username}:${challenge.realm}:${password}`);
  let ha2 = md5(`${method}:${uri}`);

  let response: string;
  if (challenge.qop) {
    response = md5(`${ha1}:${challenge.nonce}:${ncStr}:${cnonce}:auth:${ha2}`);
  } else {
    response = md5(`${ha1}:${challenge.nonce}:${ha2}`);
  }

  let parts = [
    `Digest username="${quote(username)}"`,
    `realm="${quote(challenge.realm)}"`,
    `nonce="${quote(challenge.nonce)}"`,
    `uri="${quote(uri)}"`,
    `response="${response}"`
  ];

  if (challenge.qop) {
    parts.push(`qop=auth`);
    parts.push(`nc=${ncStr}`);
    parts.push(`cnonce="${cnonce}"`);
  }

  if (challenge.opaque) {
    parts.push(`opaque="${quote(challenge.opaque)}"`);
  }

  if (challenge.algorithm) {
    parts.push(`algorithm=${challenge.algorithm}`);
  }

  return parts.join(', ');
};
