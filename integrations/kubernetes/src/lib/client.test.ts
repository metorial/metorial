import { describe, expect, it } from 'vitest';
import { createKubeClient } from './client';

// A throwaway self-signed certificate, valid for 100 years.
let certificate = `-----BEGIN CERTIFICATE-----
MIIBWTCCAQCgAwIBAgIUQeB4oTlwt9WKr8Eb0kffONs1N68wCgYIKoZIzj0EAwIw
EjEQMA4GA1UECgwHdGVzdC1jYTAgFw0yNzAxMDIxMjI2MDlaGA8yMTI2MTIwOTEy
MjYwOVowEjEQMA4GA1UECgwHdGVzdC1jYTBZMBMGByqGSM49AgEGCCqGSM49AwEH
A0IABPymJxKXxGpboGh0gzgKQjqjW2wZeM02rd8usje+ZnTHT238j0P1bNW1b/oc
QRU+TbFspC0e0r055C9BxmKKxg6jMjAwMB0GA1UdDgQWBBSWlgGZ1+ddsFEhbRMe
lhDJ+hvaPjAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQCICNZEpdC
ystK+gFBkljy8Nl8frm0oWwGkC2MRJ076BFlAiBpARkGGnrXR8YsHvE5Ch9c17aR
zT57K83Z/KPG+Atp2g==
-----END CERTIFICATE-----
`;

let privateKey = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgjh0Msr6Yej+gDQgM
Ri52VF4z/asjOxPRda3l5BPrV/KhRANCAAT8picSl8RqW6BodIM4CkI6o1tsGXjN
Nq3fLrI3vmZ0x09t/I9D9WzVtW/6HEEVPk2xbKQtHtK9OeQvQcZiisYO
-----END PRIVATE KEY-----
`;

let withoutLineBreaks = (pem: string) => pem.replaceAll('\n', '');

let connect = (auth: Parameters<typeof createKubeClient>[1], skipTlsVerify = false) =>
  createKubeClient({ clusterUrl: 'https://cluster.example.com:6443', skipTlsVerify }, auth);

describe('Kubernetes TLS credentials', () => {
  it('accepts a CA certificate, client certificate and client key in PEM', () => {
    expect(() =>
      connect({
        caCertificate: certificate,
        clientCertificate: certificate,
        clientKey: privateKey
      })
    ).not.toThrow();
  });

  it('accepts a CA bundle', () => {
    expect(() => connect({ caCertificate: certificate + certificate })).not.toThrow();
  });

  it.each([
    ['CA certificate', { caCertificate: withoutLineBreaks(certificate) }],
    [
      'client certificate',
      { clientCertificate: withoutLineBreaks(certificate), clientKey: privateKey }
    ],
    [
      'client key',
      { clientCertificate: certificate, clientKey: withoutLineBreaks(privateKey) }
    ]
  ])('names the %s when its line breaks are missing', (name, auth) => {
    expect(() => connect(auth)).toThrow(`The Kubernetes ${name} could not be read.`);
  });

  it('does not check the CA certificate when verification is skipped', () => {
    expect(() =>
      connect({ caCertificate: 'unreadable' }, /* skipTlsVerify= */ true)
    ).not.toThrow();
  });
});
