#!/usr/bin/env bun

// Loads one built integration in its own process so its bundle is released on exit.

import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLocalSlateTransport, createSlatesClient } from '@slates/client';
import type { SlateAuthenticationMethod, SlatesAction } from '@slates/proto';

export type RawIntegrationSnapshot = {
  provider: Record<string, any>;
  configSchema: Record<string, any>;
  actions: SlatesAction[];
  authMethods: SlateAuthenticationMethod[];
};

export type SnapshotWorkerResult =
  | { ok: true; snapshot: RawIntegrationSnapshot }
  | { ok: false; error: string };

async function pathExists(filePath: string) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function resolveBuiltEntryPath(dirPath: string) {
  const manifest = JSON.parse(await readFile(path.join(dirPath, 'package.json'), 'utf-8')) as {
    main?: string;
  };

  const candidates = [
    manifest.main?.startsWith('dist/') ? manifest.main : null,
    'dist/index.js',
    'dist/index.cjs',
    'dist/index.mjs'
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of new Set(candidates)) {
    const absolutePath = path.join(dirPath, candidate);
    if (await pathExists(absolutePath)) {
      return absolutePath;
    }
  }

  throw new Error(
    `Could not find a built entrypoint in ${dirPath}. Expected a file under dist/.`
  );
}

function resolveSlateExport(loaded: Record<string, any>, integrationDir: string) {
  const candidates = [
    loaded.provider,
    loaded.slate,
    loaded.default?.provider,
    loaded.default?.slate,
    loaded.default?.default,
    loaded.default
  ];

  for (const candidate of candidates) {
    if (candidate && (typeof candidate === 'object' || typeof candidate === 'function')) {
      return candidate;
    }
  }

  throw new Error(
    `Could not find a slate export in the built bundle for ${integrationDir}. Tried provider, slate, and default exports.`
  );
}

async function loadRawSnapshot(integrationDir: string): Promise<RawIntegrationSnapshot> {
  const builtEntryPath = await resolveBuiltEntryPath(integrationDir);
  const loaded = await import(pathToFileURL(builtEntryPath).href);
  const slate = resolveSlateExport(loaded, integrationDir);
  const client = createSlatesClient({
    transport: createLocalSlateTransport({ slate }),
    state: {
      config: null,
      auth: null,
      session: null
    }
  });

  try {
    const [providerResult, configSchemaResult, actionsResult, authResult] = await Promise.all([
      client.identify(),
      client.getConfigSchema(),
      client.listActions(),
      client.listAuthMethods()
    ]);

    return {
      provider: providerResult.provider,
      configSchema: configSchemaResult.schema,
      actions: actionsResult.actions,
      authMethods: authResult.authenticationMethods
    };
  } finally {
    await client.close();
  }
}

async function run() {
  const [integrationDir, outputPath] = process.argv.slice(2);
  if (!integrationDir || !outputPath) {
    console.error(
      'Usage: integration-snapshot-worker.ts <integration-dir> <output-json-path>'
    );
    process.exit(2);
  }

  let result: SnapshotWorkerResult;
  try {
    result = { ok: true, snapshot: await loadRawSnapshot(integrationDir) };
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  await writeFile(outputPath, JSON.stringify(result));
  process.exit(0);
}

if (import.meta.main) {
  await run();
}
