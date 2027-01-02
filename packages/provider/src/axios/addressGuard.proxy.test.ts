import http from 'node:http';
import type { AddressInfo } from 'node:net';
import baseAxios from 'axios';
import { expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.METORIAL_EXECUTION_ENV = 'function-bay';
  process.env.DEFLECTOR_PROXY_URL = 'http://proxy.test:8080';
});

import { SlateContext } from '../context/context';
import { runWithContext } from '../context/hook';
import { createAxios } from './index';

it('leaves private addresses to the egress proxy', async () => {
  let server = http.createServer((_request, response) => response.end('ok'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let context = new SlateContext({}, {}, {}, { key: 'example' } as any, {} as any);

  try {
    let client = createAxios({ baseURL: origin });
    let response = await runWithContext(context, () => client.get('/'));

    expect(response.data).toBe('ok');
    expect(response.config.httpAgent).toBeUndefined();
    expect((await baseAxios.create().get(origin)).data).toBe('ok');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
