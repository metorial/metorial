import { createPrivateKey, type KeyObject, X509Certificate } from 'node:crypto';
import { badRequestError, ServiceError } from '@lowerdeck/error';

let readPem = <T>(name: string, read: () => T): T => {
  try {
    return read();
  } catch {
    // The parser's error is dropped: it says nothing useful, and a key must not leak through it.
    throw new ServiceError(
      badRequestError({
        message: `The ${name} could not be read. Provide the whole PEM text, including its BEGIN and END lines and its line breaks.`,
        reason: 'invalid_pem'
      })
    );
  }
};

// Each certificate runs to the next PEM block, so that one without its END line is still seen.
let certificateBlocks = /-----BEGIN [A-Z0-9 ]*CERTIFICATE-----[\s\S]*?(?=-----BEGIN|$)/g;

/**
 * Reads a PEM certificate. For a bundle, checks every certificate and returns the first. `name`
 * identifies it in the error shown to the user, such as "MySQL CA certificate".
 *
 * Call this before passing a CA to Node's TLS options: Node ignores a CA it cannot read, and the
 * connection then fails as if the server's certificate were untrusted.
 */
export let readPemCertificate = (pem: string, name: string): X509Certificate =>
  readPem(name, () => {
    let [first = pem, ...others] = pem.match(certificateBlocks) ?? [];
    for (let other of others) new X509Certificate(other);

    return new X509Certificate(first);
  });

/**
 * Reads an unencrypted PEM private key. `name` identifies it in the error shown to the user,
 * such as "Kubernetes client key".
 */
export let readPemPrivateKey = (pem: string, name: string): KeyObject =>
  readPem(name, () => createPrivateKey(pem));
