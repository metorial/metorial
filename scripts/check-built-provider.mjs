import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const entrypoint = pathToFileURL(process.argv[2]);
const { provider } = await import(entrypoint.href);
assert.ok(provider, `Missing provider export in ${entrypoint.pathname}`);

const runtime = process.env.SLATES_SMOKE_RUNTIME;
const load = createRequire(runtime ? path.join(runtime, 'package.json') : import.meta.url);
const { createProviderHandler } = load(
  runtime ? '@slates/provider-handler' : '../packages/provider-handler/dist/index.cjs'
);
const { SLATES_PROTOCOL_VERSION, SlatesProviderProtoHandlerManager } = load(
  runtime ? '@slates/proto' : '../packages/proto/dist/index.cjs'
);
const manager = await createProviderHandler(provider, []).run();
const send = message =>
  SlatesProviderProtoHandlerManager.handleInput(manager, { jsonrpc: '2.0', ...message });
await send({ method: 'slates/hello', params: { protocol: SLATES_PROTOCOL_VERSION } });
await send({
  method: 'slates/participant.set',
  params: { participants: [{ type: 'hub', id: 'check', name: 'Package check' }] }
});
const identity = await send({
  id: 'identify',
  method: 'slates/provider.identify',
  params: {}
});
assert.ok(identity?.result?.provider?.id, JSON.stringify(identity));
