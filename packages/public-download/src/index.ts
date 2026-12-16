import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';

const reserved = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3]
] as const)
  reserved.addSubnet(network, prefix);
reserved.addAddress('168.63.129.16'); // Azure platform virtual IP

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
reserved.addSubnet('2001::', 23, 'ipv6');
reserved.addSubnet('2001:db8::', 32, 'ipv6');
reserved.addSubnet('2002::', 16, 'ipv6');
reserved.addSubnet('3fff::', 20, 'ipv6');

function isPublic(address: string) {
  if (isIP(address) === 4) return !reserved.check(address);
  return (
    isIP(address) === 6 && globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6')
  );
}

type Download = { contentType?: string; buffer: Buffer; mimeType: string; url: string };
type Options = {
  maxBytes?: number;
  timeoutMs?: number;
  accept?: string;
  allowedHosts?: readonly string[];
  upgradeHttp?: boolean;
};

async function readFile(
  raw: string,
  options: Options,
  signal: AbortSignal,
  mode: 'download' | 'availability'
) {
  const maxBytes = options.maxBytes ?? 100 * 1024 * 1024;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error();
  const url = new URL(raw);
  const host = url.hostname;
  if (options.allowedHosts && !options.allowedHosts.includes(host)) throw new Error();
  if (options.allowedHosts && options.upgradeHttp && url.protocol === 'http:' && !url.port) {
    url.protocol = 'https:';
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !host.includes('.') ||
    isIP(host) ||
    !/^[a-z0-9.-]+$/.test(host)
  )
    throw new Error();

  const addresses = await lookup(host, { all: true });
  signal.throwIfAborted();
  if (!addresses.length || !addresses.every(record => isPublic(record.address)))
    throw new Error();
  const target = addresses.find(record => record.family === 4) ?? addresses[0]!;
  // Connect directly to the vetted address. Preserve the DNS name for TLS and HTTP only.
  return new Promise<Download | boolean>((resolve, reject) => {
    const request = get(
      {
        hostname: target.address,
        servername: host,
        headers: {
          Host: host,
          Accept: options.accept ?? '*/*',
          'Accept-Encoding': 'identity'
        },
        path: url.pathname + url.search,
        agent: false,
        signal
      },
      response => {
        const fail = () => {
          reject(new Error());
          response.destroy();
        };
        response.on('error', reject);
        if (mode === 'availability') {
          if (response.statusCode === 200) resolve(true);
          else if (response.statusCode === 404 || response.statusCode === 202) resolve(false);
          else return fail();
          response.destroy();
          return;
        }
        const encoding = response.headers['content-encoding'];
        if (
          (encoding && encoding.toLowerCase() !== 'identity') ||
          response.statusCode !== 200 ||
          Number(response.headers['content-length']) > maxBytes
        )
          return fail();

        let size = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) return fail();
          chunks.push(chunk);
        });
        response.on('end', () => {
          const declared = response.headers['content-length'];
          if (declared !== undefined && Number(declared) !== size) return fail();
          resolve({
            contentType: response.headers['content-type'],
            buffer: Buffer.concat(chunks, size),
            mimeType:
              response.headers['content-type']?.split(';')[0]?.trim() ||
              'application/octet-stream',
            url: url.href
          });
        });
        response.on('close', () => {
          if (!response.complete) reject(new Error());
        });
      }
    );
    request.on('error', reject);
  });
}

async function requestFile(raw: string, options: Options, mode: 'download' | 'availability') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
  try {
    return await Promise.race([
      readFile(raw, options, controller.signal, mode),
      new Promise<never>((_, reject) =>
        controller.signal.addEventListener('abort', () => reject(new Error()))
      )
    ]);
  } catch {
    // Do not expose DNS, socket, signed URL or upstream response details.
    throw new Error('Public file download failed.');
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadPublicFile(
  raw: string,
  options: Options = {}
): Promise<Download> {
  const result = await requestFile(raw, options, 'download');
  if (typeof result === 'boolean') throw new Error('Public file download failed.');
  return result;
}

// Poll asynchronous exports without buffering their body or exposing upstream status codes.
export async function isPublicFileReady(raw: string): Promise<boolean> {
  return (await requestFile(raw, {}, 'availability')) === true;
}
