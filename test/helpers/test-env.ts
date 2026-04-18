import type { D1Migration } from '@cloudflare/vitest-pool-workers/config';
import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';

import type { Env } from '../../src/env';
import { authKvPrefixes } from '../../src/services/auth-service';

declare module 'cloudflare:workers' {
  interface ProvidedEnv extends Env {
    TEST_MIGRATIONS: D1Migration[];
  }
}

let migrationsApplied = false;

function getBoundTestEnv() {
  return env as Env & { TEST_MIGRATIONS: D1Migration[] };
}

beforeAll(async () => {
  if (migrationsApplied) {
    return;
  }

  const testEnv = getBoundTestEnv();

  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  migrationsApplied = true;
});

export function getTestEnv() {
  return getBoundTestEnv();
}

export async function clearKvPrefix(namespace: KVNamespace, prefix: string) {
  let cursor: string | undefined;

  do {
    const page = await namespace.list({ prefix, cursor });

    await Promise.all(page.keys.map((entry) => namespace.delete(entry.name)));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

export async function resetConfigState() {
  const testEnv = getTestEnv();

  await testEnv.DB.exec('DELETE FROM config_documents;');
  await clearKvPrefix(testEnv.CONFIG_KV, 'config:');
}

export async function resetPhase2State() {
  const testEnv = getTestEnv();

  await testEnv.DB.exec(`
    DELETE FROM subscription_events;
    DELETE FROM subscriptions;
    DELETE FROM sessions;
    DELETE FROM devices;
    DELETE FROM user_identities;
    DELETE FROM audit_log;
    DELETE FROM signing_keys;
    DELETE FROM users;
  `);

  await Promise.all([
    clearKvPrefix(testEnv.CONFIG_KV, authKvPrefixes.oauthState),
    clearKvPrefix(testEnv.CONFIG_KV, authKvPrefixes.exchangeCode),
  ]);
}