export interface Session {
  id: string;
  userId: string;
  deviceId: string;
  refreshTokenHash: string;
  issuedAt: string;
  expiresAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  appVersion: string | null;
  platform: string | null;
  ipHash: string | null;
}

export interface SessionWithUser extends Session {
  userDeletedAt: string | null;
  userArchivedAt: string | null;
  deviceInstallationId: string;
}

export interface CreateSessionInput {
  id: string;
  userId: string;
  deviceId: string;
  refreshTokenHash: string;
  expiresAt: string;
  appVersion?: string | null;
  platform?: string | null;
  ipHash?: string | null;
}

interface RawSession {
  id: string;
  user_id: string;
  device_id: string;
  refresh_token_hash: string;
  issued_at: string;
  expires_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
  app_version: string | null;
  platform: string | null;
  ip_hash: string | null;
}

interface RawSessionWithUser extends RawSession {
  user_deleted_at: string | null;
  user_archived_at: string | null;
  device_installation_id: string;
}

function toSession(row: RawSession): Session {
  return {
    id: row.id,
    userId: row.user_id,
    deviceId: row.device_id,
    refreshTokenHash: row.refresh_token_hash,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    lastSeenAt: row.last_seen_at,
    revokedAt: row.revoked_at,
    appVersion: row.app_version,
    platform: row.platform,
    ipHash: row.ip_hash,
  };
}

function toSessionWithUser(row: RawSessionWithUser): SessionWithUser {
  return {
    ...toSession(row),
    userDeletedAt: row.user_deleted_at,
    userArchivedAt: row.user_archived_at,
    deviceInstallationId: row.device_installation_id,
  };
}

async function readSession(statement: D1PreparedStatement): Promise<Session | null> {
  const row = await statement.first<RawSession>();
  return row ? toSession(row) : null;
}

export async function create(db: D1Database, session: CreateSessionInput): Promise<Session> {
  await db
    .prepare(
      `INSERT INTO sessions (
        id,
        user_id,
        device_id,
        refresh_token_hash,
        expires_at,
        app_version,
        platform,
        ip_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      session.id,
      session.userId,
      session.deviceId,
      session.refreshTokenHash,
      session.expiresAt,
      session.appVersion ?? null,
      session.platform ?? null,
      session.ipHash ?? null,
    )
    .run();

  const created = await findById(db, session.id);

  if (!created) {
    throw new Error('Session was created but could not be loaded.');
  }

  return created;
}

export async function findById(db: D1Database, sessionId: string): Promise<Session | null> {
  return readSession(
    db.prepare(
      `SELECT id, user_id, device_id, refresh_token_hash, issued_at, expires_at, last_seen_at, revoked_at, app_version, platform, ip_hash
       FROM sessions
       WHERE id = ?
       LIMIT 1`,
    ).bind(sessionId),
  );
}

export async function findByRefreshTokenHash(
  db: D1Database,
  hash: string,
): Promise<SessionWithUser | null> {
  const row = await db
    .prepare(
      `SELECT s.id, s.user_id, s.device_id, s.refresh_token_hash, s.issued_at, s.expires_at, s.last_seen_at, s.revoked_at,
              s.app_version, s.platform, s.ip_hash,
              u.deleted_at AS user_deleted_at,
              u.archived_at AS user_archived_at,
              d.installation_id AS device_installation_id
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
       INNER JOIN devices d ON d.id = s.device_id
       WHERE s.refresh_token_hash = ?
       LIMIT 1`,
    )
    .bind(hash)
    .first<RawSessionWithUser>();

  return row ? toSessionWithUser(row) : null;
}

export async function findActiveByUserAndDevice(
  db: D1Database,
  userId: string,
  deviceId: string,
): Promise<Session | null> {
  return readSession(
    db.prepare(
      `SELECT id, user_id, device_id, refresh_token_hash, issued_at, expires_at, last_seen_at, revoked_at, app_version, platform, ip_hash
       FROM sessions
       WHERE user_id = ?
         AND device_id = ?
         AND revoked_at IS NULL
         AND datetime(expires_at) > datetime('now')
       ORDER BY issued_at DESC
       LIMIT 1`,
    ).bind(userId, deviceId),
  );
}

export async function revoke(db: D1Database, sessionId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE sessions
       SET revoked_at = COALESCE(revoked_at, ?)
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), sessionId)
    .run();
}

export async function revokeAllForUser(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE sessions
       SET revoked_at = COALESCE(revoked_at, ?)
       WHERE user_id = ?`,
    )
    .bind(new Date().toISOString(), userId)
    .run();
}

export async function revokeAllForDevice(db: D1Database, deviceId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE sessions
       SET revoked_at = COALESCE(revoked_at, ?)
       WHERE device_id = ?`,
    )
    .bind(new Date().toISOString(), deviceId)
    .run();
}

export async function updateLastSeen(db: D1Database, sessionId: string, ipHash?: string | null): Promise<void> {
  await db
    .prepare(
      `UPDATE sessions
       SET last_seen_at = ?,
           ip_hash = ?
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), ipHash ?? null, sessionId)
    .run();
}