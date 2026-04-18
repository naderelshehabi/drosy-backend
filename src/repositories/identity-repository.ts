export interface Identity {
  id: string;
  userId: string;
  provider: string;
  providerSubject: string;
  email: string | null;
  scopes: string[];
  accessTokenEncrypted: string | null;
  refreshTokenEncrypted: string | null;
  tokenExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateIdentityInput {
  id: string;
  userId: string;
  provider: string;
  providerSubject: string;
  email?: string | null;
  scopes?: string[];
  accessTokenEncrypted?: string | null;
  refreshTokenEncrypted?: string | null;
  tokenExpiresAt?: string | null;
}

export interface UpdateIdentityInput {
  email?: string | null;
  scopes?: string[];
  accessTokenEncrypted?: string | null;
  refreshTokenEncrypted?: string | null;
  tokenExpiresAt?: string | null;
}

interface RawIdentity {
  id: string;
  user_id: string;
  provider: string;
  provider_subject: string;
  email: string | null;
  scopes_json: string | null;
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  token_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

function toIdentity(row: RawIdentity): Identity {
  return {
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    providerSubject: row.provider_subject,
    email: row.email,
    scopes: row.scopes_json ? ((JSON.parse(row.scopes_json) as unknown[]).filter((scope): scope is string => typeof scope === 'string')) : [],
    accessTokenEncrypted: row.access_token_encrypted,
    refreshTokenEncrypted: row.refresh_token_encrypted,
    tokenExpiresAt: row.token_expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function readIdentity(statement: D1PreparedStatement): Promise<Identity | null> {
  const row = await statement.first<RawIdentity>();
  return row ? toIdentity(row) : null;
}

export async function create(db: D1Database, input: CreateIdentityInput): Promise<Identity> {
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO user_identities (
        id,
        user_id,
        provider,
        provider_subject,
        email,
        scopes_json,
        access_token_encrypted,
        refresh_token_encrypted,
        token_expires_at,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.id,
      input.userId,
      input.provider,
      input.providerSubject,
      input.email ?? null,
      JSON.stringify(input.scopes ?? []),
      input.accessTokenEncrypted ?? null,
      input.refreshTokenEncrypted ?? null,
      input.tokenExpiresAt ?? null,
      now,
      now,
    )
    .run();

  const identity = await findById(db, input.id);

  if (!identity) {
    throw new Error('Identity was created but could not be loaded.');
  }

  return identity;
}

export async function update(db: D1Database, id: string, fields: UpdateIdentityInput): Promise<Identity | null> {
  const assignments: string[] = [];
  const values: Array<string | null> = [];

  if (Object.prototype.hasOwnProperty.call(fields, 'email')) {
    assignments.push('email = ?');
    values.push(fields.email ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(fields, 'scopes')) {
    assignments.push('scopes_json = ?');
    values.push(JSON.stringify(fields.scopes ?? []));
  }

  if (Object.prototype.hasOwnProperty.call(fields, 'accessTokenEncrypted')) {
    assignments.push('access_token_encrypted = ?');
    values.push(fields.accessTokenEncrypted ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(fields, 'refreshTokenEncrypted')) {
    assignments.push('refresh_token_encrypted = ?');
    values.push(fields.refreshTokenEncrypted ?? null);
  }

  if (Object.prototype.hasOwnProperty.call(fields, 'tokenExpiresAt')) {
    assignments.push('token_expires_at = ?');
    values.push(fields.tokenExpiresAt ?? null);
  }

  if (assignments.length === 0) {
    return findById(db, id);
  }

  assignments.push('updated_at = ?');
  values.push(new Date().toISOString());

  await db
    .prepare(
      `UPDATE user_identities
       SET ${assignments.join(', ')}
       WHERE id = ?`,
    )
    .bind(...values, id)
    .run();

  return findById(db, id);
}

export async function findById(db: D1Database, id: string): Promise<Identity | null> {
  return readIdentity(
    db.prepare(
      `SELECT id, user_id, provider, provider_subject, email, scopes_json, access_token_encrypted,
              refresh_token_encrypted, token_expires_at, created_at, updated_at
       FROM user_identities
       WHERE id = ?
       LIMIT 1`,
    ).bind(id),
  );
}

export async function findByProviderSubject(
  db: D1Database,
  provider: string,
  providerSubject: string,
): Promise<Identity | null> {
  return readIdentity(
    db.prepare(
      `SELECT id, user_id, provider, provider_subject, email, scopes_json, access_token_encrypted,
              refresh_token_encrypted, token_expires_at, created_at, updated_at
       FROM user_identities
       WHERE provider = ?
         AND provider_subject = ?
       LIMIT 1`,
    ).bind(provider, providerSubject),
  );
}

export async function findByUserAndProvider(
  db: D1Database,
  userId: string,
  provider: string,
): Promise<Identity | null> {
  return readIdentity(
    db.prepare(
      `SELECT id, user_id, provider, provider_subject, email, scopes_json, access_token_encrypted,
              refresh_token_encrypted, token_expires_at, created_at, updated_at
       FROM user_identities
       WHERE user_id = ?
         AND provider = ?
       ORDER BY created_at DESC
       LIMIT 1`,
    ).bind(userId, provider),
  );
}

export async function listByUser(db: D1Database, userId: string): Promise<Identity[]> {
  const result = await db
    .prepare(
      `SELECT id, user_id, provider, provider_subject, email, scopes_json, access_token_encrypted,
              refresh_token_encrypted, token_expires_at, created_at, updated_at
       FROM user_identities
       WHERE user_id = ?
       ORDER BY created_at ASC`,
    )
    .bind(userId)
    .all<RawIdentity>();

  return (result.results ?? []).map(toIdentity);
}

export async function countByUser(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM user_identities
       WHERE user_id = ?`,
    )
    .bind(userId)
    .first<{ count: number | string }>();

  return Number(row?.count ?? 0);
}

export async function deleteById(db: D1Database, id: string): Promise<void> {
  await db
    .prepare(
      `DELETE FROM user_identities
       WHERE id = ?`,
    )
    .bind(id)
    .run();
}