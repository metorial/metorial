import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { type AxiosAdapter, getAdapter, type InternalAxiosRequestConfig } from 'axios';
import { createApiServiceError } from '../error/api';
import { isPublicAddress } from './publicAddress';
import { buildAxiosRequestUrl } from './url';

type LookupCallback = (
  error: Error | null,
  address: string | LookupAddress[],
  family?: number
) => void;

type Lookup = (hostname: string, options: LookupOptions, callback: LookupCallback) => void;

type ConnectionOptions = {
  host?: string;
  socketPath?: string;
  lookup?: Lookup;
};

let agentOptions = { keepAlive: true, scheduling: 'lifo', timeout: 5000 } as const;

class AddressNotAllowedError extends Error {}

// Function Bay runs cloud integrations without a network policy unless it gives them an egress
// proxy. Everywhere else the proxy decides (on-prem reports `knative`), or there is nothing to
// protect (the CLI, tests, the local runner).
export let isAddressGuardEnabled = (env: NodeJS.ProcessEnv = process.env) =>
  env.METORIAL_EXECUTION_ENV === 'function-bay' &&
  !env.DEFLECTOR_PROXY_URL &&
  !env.METORIAL_LOCAL_RUNNER_CONFIG;

let assertPublicAddress = (address: string) => {
  if (!isPublicAddress(address)) throw new AddressNotAllowedError();
};

// The socket connects to one of exactly the addresses that were checked, so DNS can't answer
// differently between the check and the connection.
let createGuardedLookup =
  (lookup: Lookup): Lookup =>
  (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, result, family) => {
      if (error) return callback(error, '');

      let addresses = Array.isArray(result)
        ? result
        : [{ address: result, family: family ?? isIP(result) }];

      let [first] = addresses;
      if (!first || !addresses.every(({ address }) => isPublicAddress(address))) {
        return callback(new AddressNotAllowedError(), '');
      }

      if (options.all) return callback(null, addresses);
      callback(null, first.address, first.family);
    });
  };

let guardedAgents = new WeakSet<http.Agent>();

// Redirects get their connections from the same agents, so every hop is checked too.
let guardAgent = <T extends http.Agent>(agent: T): T => {
  if (guardedAgents.has(agent)) return agent;
  guardedAgents.add(agent);

  let target = agent as unknown as {
    createConnection: (options: ConnectionOptions, callback: unknown) => unknown;
  };
  let createConnection = target.createConnection;

  target.createConnection = function (options, callback) {
    if (options.socketPath) throw new AddressNotAllowedError();

    let host = (options.host ?? '').replace(/^\[|\]$/g, '');
    if (isIP(host)) assertPublicAddress(host);

    let lookup = createGuardedLookup(options.lookup ?? (dnsLookup as Lookup));
    return createConnection.call(this, { ...options, lookup }, callback);
  };

  return agent;
};

let defaultHttpAgent: http.Agent | undefined;
let defaultHttpsAgent: https.Agent | undefined;

let assertHttpUrl = (config: InternalAxiosRequestConfig) => {
  let url = buildAxiosRequestUrl(config);
  if (!URL.canParse(url)) return;

  let { protocol } = new URL(url);
  if (protocol !== 'http:' && protocol !== 'https:') throw new AddressNotAllowedError();
};

let isAddressNotAllowed = (error: unknown): boolean => {
  for (let depth = 0; error instanceof Error && depth < 5; depth++) {
    if (error instanceof AddressNotAllowedError) return true;
    error = error.cause;
  }

  return false;
};

let guardedAdapters = new WeakSet<AxiosAdapter>();

export let guardAdapter = (adapter: AxiosAdapter): AxiosAdapter => {
  if (!isAddressGuardEnabled() || guardedAdapters.has(adapter)) return adapter;

  // fetch doesn't use the agents.
  let request = adapter === getAdapter('fetch') ? getAdapter('http') : adapter;

  let guarded: AxiosAdapter = async config => {
    try {
      assertHttpUrl(config);

      config.httpAgent = guardAgent(
        config.httpAgent ?? (defaultHttpAgent ??= new http.Agent(agentOptions))
      );
      config.httpsAgent = guardAgent(
        config.httpsAgent ?? (defaultHttpsAgent ??= new https.Agent(agentOptions))
      );

      // A proxy would resolve the host itself, and HTTP/2 sessions don't use the agents.
      config.proxy = false;
      config.httpVersion = 1;

      return await request(config);
    } catch (error) {
      if (!isAddressNotAllowed(error)) throw error;

      throw createApiServiceError('The request URL is not allowed.', {
        reason: 'request_url_not_allowed'
      });
    }
  };

  guardedAdapters.add(guarded);
  return guarded;
};
