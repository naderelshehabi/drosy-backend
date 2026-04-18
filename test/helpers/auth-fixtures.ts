import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';

import { verifyAccessToken } from '../../src/crypto/signing';
import { createApp } from '../../src/index';
import * as userRepository from '../../src/repositories/user-repository';
import { bootstrapSigningKey } from '../../src/scripts/bootstrap-signing-key';
import * as sessionService from '../../src/services/session-service';

import { getTestEnv } from './test-env';

export function buildDeviceMeta(
  overrides: Partial<sessionService.DeviceMeta> = {},
): sessionService.DeviceMeta {
  return {
    installationId: overrides.installationId ?? 'installation-default',
    deviceName: overrides.deviceName ?? 'Pixel Test',
    platform: overrides.platform ?? 'android',
    appVersion: overrides.appVersion ?? '1.0.0',
    locale: overrides.locale ?? 'en-US',
  };
}

export async function ensureSigningKey() {
  const env = getTestEnv();
  const existing = await env.DB.prepare(
    `SELECT id
     FROM signing_keys
     WHERE purpose = 'access_token'
     LIMIT 1`,
  ).first<{ id: string }>();

  if (!existing) {
    await bootstrapSigningKey(env);
  }
}

export async function seedUser(overrides: Partial<userRepository.CreateUserInput> = {}) {
  const env = getTestEnv();
  const id = overrides.id ?? 'usr_test_user';
  const existing = await userRepository.findById(env.DB, id);

  if (existing) {
    return existing;
  }

  return userRepository.create(env.DB, {
    id,
    email: overrides.email ?? 'test@example.com',
    displayName: overrides.displayName ?? 'Test User',
    avatarUrl: overrides.avatarUrl ?? 'https://example.com/avatar.png',
  });
}

export async function issueSessionForUser(
  userId: string,
  overrides: Partial<sessionService.DeviceMeta> = {},
) {
  await ensureSigningKey();

  return sessionService.issueSession(getTestEnv(), {
    userId,
    deviceMeta: buildDeviceMeta(overrides),
  });
}

export async function getActivePublicKeys() {
  const rows = await getTestEnv().DB.prepare(
    `SELECT id, algorithm, public_key
     FROM signing_keys
     WHERE purpose = 'access_token'
       AND is_active = 1`,
  ).all<{ id: string; algorithm: 'EdDSA' | 'RS256'; public_key: string }>();

  return (rows.results ?? []).map((row) => ({
    id: row.id,
    algorithm: row.algorithm,
    publicKey: JSON.parse(row.public_key),
  }));
}

export async function verifyAccessTokenForTests(token: string) {
  return verifyAccessToken(token, await getActivePublicKeys());
}

export async function callApp(
  url: string,
  init?: RequestInit,
  app = createApp(),
) {
  const ctx = createExecutionContext();
  const response = await app.fetch(new Request(url, init), getTestEnv(), ctx);

  await waitOnExecutionContext(ctx);
  return response;
}

export function authHeaders(accessToken: string, headers?: HeadersInit): Headers {
  const result = new Headers(headers);
  result.set('Authorization', `Bearer ${accessToken}`);

  return result;
}