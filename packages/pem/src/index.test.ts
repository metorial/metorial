import { describe, expect, it } from 'vitest';
import { readPemCertificates, readPemPrivateKey } from './index';

// A throwaway self-signed certificate, valid for 100 years.
let certificate = `-----BEGIN CERTIFICATE-----
MIIBWTCCAQCgAwIBAgIUSmJdkj1rXuLIPTW/GlmGlCTHAJQwCgYIKoZIzj0EAwIw
EjEQMA4GA1UECgwHdGVzdC1jYTAgFw0yNzAxMDIxMjMyMjhaGA8yMTI2MTIwOTEy
MzIyOFowEjEQMA4GA1UECgwHdGVzdC1jYTBZMBMGByqGSM49AgEGCCqGSM49AwEH
A0IABB3n+SpPHnh8Ih7t7IuSUybZUyeEzF1tx+M8R3xl8dWTvtUbH7TfsCAnht5W
cw5p+6A4n5vG0+AKIIjQVA0qZ6qjMjAwMB0GA1UdDgQWBBTVryjFRkrcFU6HN8Gw
xfdkCTLfSTAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQCIDUwOVHE
vKI3DeiKQD3heT6Xy1PVieUfwWUD7PxA1xPPAiA+9ouf8WYsBB6epNVyeZRF6JD3
WgCg/qS/vXDjPxA4BQ==
-----END CERTIFICATE-----
`;

let privateKey = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgy4kUzRCr/ik/xSJd
JkM06RCuvEFpNbOf6zCRPPcwxiahRANCAAQd5/kqTx54fCIe7eyLklMm2VMnhMxd
bcfjPEd8ZfHVk77VGx+037AgJ4beVnMOafugOJ+bxtPgCiCI0FQNKmeq
-----END PRIVATE KEY-----
`;

let withoutLineBreaks = (pem: string) => pem.replaceAll('\n', '');

describe('readPemCertificates', () => {
  it.each([
    ['a certificate', certificate, 1],
    ['CRLF line breaks', certificate.replaceAll('\n', '\r\n'), 1],
    ['a certificate after its private key', privateKey + certificate, 1],
    ['a bundle', certificate + certificate, 2],
    ['a bundle with comments', `# First\n${certificate}\n# Second\n${certificate}`, 2]
  ])('reads %s', (_, pem, count) => {
    let subjects = readPemCertificates(pem, 'CA certificate').map(({ subject }) => subject);
    expect(subjects).toEqual(Array.from({ length: count }, () => 'O=test-ca'));
  });

  it.each([
    ['missing line breaks', withoutLineBreaks(certificate)],
    ['a private key', privateKey],
    ['other text', 'not a certificate'],
    ['a bundle with a cut-off certificate', certificate + certificate.slice(0, 200)],
    [
      'a bundle with a certificate missing its line breaks',
      certificate + withoutLineBreaks(certificate)
    ],
    ['a bundle with no line break between certificates', certificate.trimEnd() + certificate],
    ['a bundle with an indented certificate', `${certificate}  ${certificate}`]
  ])('names the value when given %s', (_, pem) => {
    expect(() => readPemCertificates(pem, 'CA certificate')).toThrow(
      'The CA certificate could not be read.'
    );
  });
});

describe('readPemPrivateKey', () => {
  it('reads a private key', () => {
    expect(readPemPrivateKey(privateKey, 'client key').asymmetricKeyType).toBe('ec');
  });

  it.each([
    ['missing line breaks', withoutLineBreaks(privateKey)],
    ['a certificate', certificate]
  ])('names the value when given %s', (_, pem) => {
    expect(() => readPemPrivateKey(pem, 'client key')).toThrow(
      'The client key could not be read.'
    );
  });
});
