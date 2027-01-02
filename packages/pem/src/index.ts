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

// Takes whole lines, up to the next one that begins a PEM block, so that the text around a marker
// that makes OpenSSL reject a certificate is still there when it is read.
let certificateBlocks =
  /^.*-----BEGIN [A-Z0-9 ]*CERTIFICATE-----[\s\S]*?(?=^.*-----BEGIN|(?![\s\S]))/gm;

/**
 * Reads every certificate in a PEM text, which can be a bundle. `name` identifies the text in the
 * error shown to the user, such as "MySQL CA certificate".
 *
 * Call this before passing a CA to Node's TLS options: Node ignores a CA it cannot read, and the
 * connection then fails as if the server's certificate were untrusted.
 */
export let readPemCertificates = (
  pem: string,
  name: string
): [X509Certificate, ...X509Certificate[]] =>
  readPem(name, () => {
    let [first = pem, ...others] = pem.match(certificateBlocks) ?? [];
    return [new X509Certificate(first), ...others.map(other => new X509Certificate(other))];
  });

/**
 * Reads an unencrypted PEM private key. `name` identifies it in the error shown to the user,
 * such as "Kubernetes client key".
 */
export let readPemPrivateKey = (pem: string, name: string): KeyObject =>
  readPem(name, () => createPrivateKey(pem));
