import { generateId } from '../utils/id';

export interface Device {
  id: string;
  userId: string;
  installationId: string;
  deviceName: string | null;
  platform: string | null;
  appVersion: string | null;
  pushToken: string | null;
  locale: string | null;
  isActive: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  deactivatedAt: string | null;
}

export interface UpsertDeviceInput {
  userId: string;
  installationId: string;
  deviceName: string;
  platform: string;
  appVersion: string;
  locale?: string | null;
  pushToken?: string | null;
}

export interface UpsertDeviceResult {
  device: Device;
  created: boolean;
  reactivated: boolean;
}

interface RawDevice {
  id: string;
  user_id: string;
  installation_id: string;
  device_name: string | null;
  platform: string | null;
  app_version: string | null;
  push_token: string | null;
  locale: string | null;
  is_active: number;
  last_seen_at: string | null;
  created_at: string;
  deactivated_at: string | null;
}

function toDevice(row: RawDevice): Device {
  return {
    id: row.id,
    userId: row.user_id,
    installationId: row.installation_id,
    deviceName: row.device_name,
    platform: row.platform,
    appVersion: row.app_version,
    pushToken: row.push_token,
    locale: row.locale,
    isActive: row.is_active === 1,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
    deactivatedAt: row.deactivated_at,
  };
}

async function readDevice(statement: D1PreparedStatement): Promise<Device | null> {
  const row = await statement.first<RawDevice>();
  return row ? toDevice(row) : null;
}

async function findByInstallation(
  db: D1Database,
  userId: string,
  installationId: string,
): Promise<Device | null> {
  return readDevice(
    db.prepare(
      `SELECT id, user_id, installation_id, device_name, platform, app_version, push_token, locale, is_active,
              last_seen_at, created_at, deactivated_at
       FROM devices
       WHERE user_id = ?
         AND installation_id = ?
       LIMIT 1`,
    ).bind(userId, installationId),
  );
}

export async function upsert(db: D1Database, device: UpsertDeviceInput): Promise<UpsertDeviceResult> {
  const existing = await findByInstallation(db, device.userId, device.installationId);
  const now = new Date().toISOString();
  const deviceId = existing?.id ?? generateId('dev_');

  await db
    .prepare(
      `INSERT INTO devices (
        id,
        user_id,
        installation_id,
        device_name,
        platform,
        app_version,
        push_token,
        locale,
        is_active,
        last_seen_at,
        created_at,
        deactivated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL)
      ON CONFLICT(user_id, installation_id) DO UPDATE SET
        device_name = excluded.device_name,
        platform = excluded.platform,
        app_version = excluded.app_version,
        push_token = excluded.push_token,
        locale = excluded.locale,
        is_active = 1,
        last_seen_at = excluded.last_seen_at,
        deactivated_at = NULL`,
    )
    .bind(
      deviceId,
      device.userId,
      device.installationId,
      device.deviceName,
      device.platform,
      device.appVersion,
      device.pushToken ?? null,
      device.locale ?? null,
      now,
      existing?.createdAt ?? now,
    )
    .run();

  const upserted = await findByInstallation(db, device.userId, device.installationId);

  if (!upserted) {
    throw new Error('Device was upserted but could not be loaded.');
  }

  return {
    device: upserted,
    created: !existing,
    reactivated: Boolean(existing && !existing.isActive),
  };
}

export async function countActive(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM devices
       WHERE user_id = ?
         AND is_active = 1`,
    )
    .bind(userId)
    .first<{ count: number | string }>();

  return Number(row?.count ?? 0);
}

export async function listActive(db: D1Database, userId: string): Promise<Device[]> {
  const result = await db
    .prepare(
      `SELECT id, user_id, installation_id, device_name, platform, app_version, push_token, locale, is_active,
              last_seen_at, created_at, deactivated_at
       FROM devices
       WHERE user_id = ?
         AND is_active = 1
       ORDER BY COALESCE(last_seen_at, created_at) DESC, created_at DESC`,
    )
    .bind(userId)
    .all<RawDevice>();

  return (result.results ?? []).map(toDevice);
}

export async function deactivate(db: D1Database, deviceId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE devices
       SET is_active = 0,
           deactivated_at = COALESCE(deactivated_at, ?)
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), deviceId)
    .run();
}

export async function findById(db: D1Database, deviceId: string): Promise<Device | null> {
  return readDevice(
    db.prepare(
      `SELECT id, user_id, installation_id, device_name, platform, app_version, push_token, locale, is_active,
              last_seen_at, created_at, deactivated_at
       FROM devices
       WHERE id = ?
       LIMIT 1`,
    ).bind(deviceId),
  );
}