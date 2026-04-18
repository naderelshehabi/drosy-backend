export interface User {
  id: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  archivedAt: string | null;
  lastSeenAt: string | null;
}

export interface CreateUserInput {
  id: string;
  email?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
}

export interface UpdateUserInput {
  displayName?: string | null;
  avatarUrl?: string | null;
}

interface RawUser {
  id: string;
  email: string | null;
  display_name: string | null;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  archived_at: string | null;
  last_seen_at: string | null;
}

function toUser(row: RawUser): User {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    archivedAt: row.archived_at,
    lastSeenAt: row.last_seen_at,
  };
}

async function readUser(statement: D1PreparedStatement): Promise<User | null> {
  const row = await statement.first<RawUser>();
  return row ? toUser(row) : null;
}

export async function create(db: D1Database, input: CreateUserInput): Promise<User> {
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO users (id, email, display_name, avatar_url, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(input.id, input.email ?? null, input.displayName ?? null, input.avatarUrl ?? null, now, now)
    .run();

  const user = await findById(db, input.id);

  if (!user) {
    throw new Error('User was created but could not be loaded.');
  }

  return user;
}

export async function findById(db: D1Database, id: string): Promise<User | null> {
  return readUser(
    db.prepare(
      `SELECT id, email, display_name, avatar_url, created_at, updated_at, deleted_at, archived_at, last_seen_at
       FROM users
       WHERE id = ?
         AND deleted_at IS NULL
       LIMIT 1`,
    ).bind(id),
  );
}

export async function findByIdentity(
  db: D1Database,
  provider: string,
  providerSubject: string,
): Promise<User | null> {
  return readUser(
    db.prepare(
      `SELECT u.id, u.email, u.display_name, u.avatar_url, u.created_at, u.updated_at, u.deleted_at, u.archived_at, u.last_seen_at
       FROM users u
       INNER JOIN user_identities ui ON ui.user_id = u.id
       WHERE ui.provider = ?
         AND ui.provider_subject = ?
         AND u.deleted_at IS NULL
       LIMIT 1`,
    ).bind(provider, providerSubject),
  );
}

export async function update(db: D1Database, id: string, fields: UpdateUserInput): Promise<User | null> {
  const assignments: string[] = [];
  const values: Array<string | null> = [];

  if (Object.prototype.hasOwnProperty.call(fields, 'displayName')) {
    assignments.push('display_name = ?');
    values.push(fields.displayName ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(fields, 'avatarUrl')) {
    assignments.push('avatar_url = ?');
    values.push(fields.avatarUrl ?? null);
  }

  if (assignments.length === 0) {
    return findById(db, id);
  }

  assignments.push('updated_at = ?');
  values.push(new Date().toISOString());

  await db
    .prepare(
      `UPDATE users
       SET ${assignments.join(', ')}
       WHERE id = ?
         AND deleted_at IS NULL`,
    )
    .bind(...values, id)
    .run();

  return findById(db, id);
}

export async function softDelete(db: D1Database, id: string): Promise<void> {
  const now = new Date().toISOString();

  await db
    .prepare(
      `UPDATE users
       SET deleted_at = COALESCE(deleted_at, ?),
           archived_at = COALESCE(archived_at, ?),
           updated_at = ?
       WHERE id = ?`,
    )
    .bind(now, now, now, id)
    .run();
}

export async function findSoftDeletedBefore(db: D1Database, cutoffDate: string): Promise<User[]> {
  const result = await db
    .prepare(
      `SELECT id, email, display_name, avatar_url, created_at, updated_at, deleted_at, archived_at, last_seen_at
       FROM users
       WHERE deleted_at IS NOT NULL
         AND deleted_at < ?
       ORDER BY deleted_at ASC`,
    )
    .bind(cutoffDate)
    .all<RawUser>();

  return (result.results ?? []).map(toUser);
}

export async function redactPersonalData(db: D1Database, id: string): Promise<void> {
  await db
    .prepare(
      `UPDATE users
       SET email = NULL,
           display_name = '[deleted]',
           avatar_url = NULL,
           updated_at = ?
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), id)
    .run();
}