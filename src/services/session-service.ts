import { AuthenticationError, ConflictError } from '../middleware/errors';
import {
  ACCESS_TOKEN_TTL,
  decryptPrivateKey,
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
} from '../crypto/signing';
import type { Env } from '../env';
import type { Device } from '../repositories/device-repository';
import * as deviceRepository from '../repositories/device-repository';
import * as sessionRepository from '../repositories/session-repository';
import { generateId } from '../utils/id';

const REFRESH_TOKEN_TTL_DAYS = 30;

export interface DeviceMeta {
  installationId: string;
  deviceName: string;
  platform: string;
  appVersion: string;
  locale?: string | null;
}

export interface IssueSessionInput {
  userId: string;
  deviceMeta: DeviceMeta;
  ipHash?: string | null;
}

export interface RefreshSessionInput {
  refreshToken: string;
  deviceMeta: DeviceMeta;
  ipHash?: string | null;
}

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
}

interface PlanLimits {
  maxDevices: number;
}

interface RawPlan {
  limits_json: string;
}

interface RawSigningKey {
  id: string;
  algorithm: 'EdDSA' | 'RS256';
  private_key_encrypted: string;
}

export class DeviceLimitExceededError extends ConflictError {
  constructor(devices: Device[]) {
    super('Device limit exceeded for the current plan.', { devices });
    this.name = 'DeviceLimitExceededError';
  }
}

async function resolvePlanLimits(env: Env, _userId: string): Promise<PlanLimits> {
  const row = await env.DB.prepare(
    `SELECT limits_json
     FROM plans
     WHERE code = 'free'
       AND is_active = 1
     LIMIT 1`,
  ).first<RawPlan>();

  if (!row) {
    throw new Error('The default free plan is not configured.');
  }

  const limits = JSON.parse(row.limits_json) as { maxDevices?: unknown };

  return {
    maxDevices: typeof limits.maxDevices === 'number' ? limits.maxDevices : 1,
  };
}

async function loadActiveSigningKey(env: Env): Promise<RawSigningKey> {
  const row = await env.DB.prepare(
    `SELECT id, algorithm, private_key_encrypted
     FROM signing_keys
     WHERE purpose = 'access_token'
       AND is_active = 1
     ORDER BY created_at DESC
     LIMIT 1`,
  ).first<RawSigningKey>();

  if (!row) {
    throw new Error('No active access-token signing key is configured.');
  }

  return row;
}

function buildRefreshExpiry(): string {
  return new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

async function enforceDeviceLimit(
  env: Env,
  userId: string,
  currentDeviceId: string,
  revertOnFailure: boolean,
): Promise<void> {
  const [limits, activeCount] = await Promise.all([
    resolvePlanLimits(env, userId),
    deviceRepository.countActive(env.DB, userId),
  ]);

  if (activeCount <= limits.maxDevices) {
    return;
  }

  if (revertOnFailure) {
    await deviceRepository.deactivate(env.DB, currentDeviceId);
  }

  const devices = await deviceRepository.listActive(env.DB, userId);
  throw new DeviceLimitExceededError(devices);
}

export async function issueSession(env: Env, input: IssueSessionInput): Promise<SessionTokens> {
  const upsertedDevice = await deviceRepository.upsert(env.DB, {
    userId: input.userId,
    installationId: input.deviceMeta.installationId,
    deviceName: input.deviceMeta.deviceName,
    platform: input.deviceMeta.platform,
    appVersion: input.deviceMeta.appVersion,
    locale: input.deviceMeta.locale ?? null,
  });

  await enforceDeviceLimit(
    env,
    input.userId,
    upsertedDevice.device.id,
    upsertedDevice.created || upsertedDevice.reactivated,
  );

  const activeSession = await sessionRepository.findActiveByUserAndDevice(
    env.DB,
    input.userId,
    upsertedDevice.device.id,
  );

  if (activeSession) {
    await sessionRepository.revoke(env.DB, activeSession.id);
  }

  const sessionId = generateId('ses_');
  const refreshToken = generateRefreshToken();
  const refreshTokenHash = await hashRefreshToken(refreshToken);
  const signingKey = await loadActiveSigningKey(env);
  const privateKey = await decryptPrivateKey(signingKey.private_key_encrypted, env.TOKEN_SIGNING_WRAPPING_KEY);
  const accessToken = await signAccessToken(
    {
      sub: input.userId,
      did: upsertedDevice.device.id,
      jti: sessionId,
    },
    privateKey,
    signingKey.id,
    signingKey.algorithm,
  );

  await sessionRepository.create(env.DB, {
    id: sessionId,
    userId: input.userId,
    deviceId: upsertedDevice.device.id,
    refreshTokenHash,
    expiresAt: buildRefreshExpiry(),
    appVersion: input.deviceMeta.appVersion,
    platform: input.deviceMeta.platform,
    ipHash: input.ipHash ?? null,
  });

  return {
    accessToken,
    refreshToken,
    expiresIn: ACCESS_TOKEN_TTL,
    tokenType: 'Bearer',
  };
}

export async function refreshSession(env: Env, input: RefreshSessionInput): Promise<SessionTokens> {
  const refreshTokenHash = await hashRefreshToken(input.refreshToken);
  const session = await sessionRepository.findByRefreshTokenHash(env.DB, refreshTokenHash);

  if (!session) {
    throw new AuthenticationError('Invalid refresh token.');
  }

  if (session.deviceInstallationId !== input.deviceMeta.installationId) {
    throw new AuthenticationError('Refresh token is not valid for this device.');
  }

  if (session.revokedAt) {
    throw new AuthenticationError('Refresh session has been revoked.');
  }

  if (session.userDeletedAt) {
    throw new AuthenticationError('The user account has been deleted.');
  }

  if (Date.parse(session.expiresAt) <= Date.now()) {
    throw new AuthenticationError('Refresh session has expired.');
  }

  await sessionRepository.revoke(env.DB, session.id);

  return issueSession(env, {
    userId: session.userId,
    deviceMeta: input.deviceMeta,
    ipHash: input.ipHash ?? null,
  });
}

export async function revokeSession(env: Env, sessionId: string): Promise<void> {
  await sessionRepository.revoke(env.DB, sessionId);
}

export async function revokeAllForUser(env: Env, userId: string): Promise<void> {
  await sessionRepository.revokeAllForUser(env.DB, userId);
}