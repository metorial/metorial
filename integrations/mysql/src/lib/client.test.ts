import type { ConnectionOptions } from 'mysql2/promise';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ConnectionConfig, MySQLClient } from './client';

let createConnection = vi.hoisted(() => vi.fn<(options: ConnectionOptions) => unknown>());

vi.mock('mysql2/promise', () => ({ createConnection }));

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

let unreadable = certificate.replaceAll('\n', '');

let query = (config: Partial<ConnectionConfig>) =>
  new MySQLClient({
    host: 'db.example.com',
    port: 3306,
    database: 'app',
    username: 'user',
    password: 'password',
    sslMode: 'required',
    ...config
  }).query('SELECT 1');

describe('MySQL CA certificate', () => {
  beforeEach(() => {
    createConnection.mockReset().mockResolvedValue({
      query: async () => [[], []],
      end: async () => undefined
    });
  });

  it('passes a readable CA certificate to the connection', async () => {
    await query({ sslCa: certificate });

    expect(createConnection.mock.calls[0]?.[0].ssl).toEqual({
      ca: certificate,
      rejectUnauthorized: true
    });
  });

  it('refuses a CA certificate whose line breaks are missing', async () => {
    await expect(query({ sslCa: unreadable })).rejects.toThrow(
      'The MySQL CA certificate could not be read.'
    );
    expect(createConnection).not.toHaveBeenCalled();
  });

  it.each([
    ['SSL is disabled', { sslMode: 'disabled' as const }],
    ['certificates are not verified', { sslRejectUnauthorized: false }]
  ])('does not check the CA certificate when %s', async (_, config) => {
    await expect(query({ sslCa: unreadable, ...config })).resolves.toBeDefined();
  });
});
