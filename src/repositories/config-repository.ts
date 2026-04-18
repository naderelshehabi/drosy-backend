import { nanoid } from 'nanoid';

import type { ConfigChannel, ConfigPlatform } from '../schemas/config';

export type ConfigDocumentStatus = 'draft' | 'active' | 'archived';

export interface ConfigSelector {
  environment: string;
  schemaVersion: number;
  platform: ConfigPlatform;
  channel: ConfigChannel;
}

export interface ExactConfigSelector extends ConfigSelector {
  configVersion: string;
}

export interface ConfigDocumentPayload extends Record<string, unknown> {
  schemaVersion: number;
  configVersion: string;
  environment: string;
  platform: ConfigPlatform;
  channel: ConfigChannel;
}

export interface ConfigDocument {
  id: string;
  environment: string;
  schemaVersion: number;
  configVersion: string;
  platform: ConfigPlatform;
  channel: ConfigChannel;
  status: ConfigDocumentStatus;
  payloadJson: ConfigDocumentPayload;
  etag: string;
  publishedAt: string | null;
  publishedBy: string | null;
  supersedesConfigVersion: string | null;
  createdAt: string;
}

export interface CreateDraftDocumentInput extends ExactConfigSelector {
  payloadJson: ConfigDocumentPayload;
  etag: string;
}

export interface ConfigHistoryQuery extends ConfigSelector {
  limit: number;
  offset: number;
}

interface RawConfigDocument {
  id: string;
  environment: string;
  schema_version: number;
  config_version: string;
  platform: ConfigPlatform;
  channel: ConfigChannel;
  status: ConfigDocumentStatus;
  payload_json: string;
  etag: string;
  published_at: string | null;
  published_by: string | null;
  supersedes_config_version: string | null;
  created_at: string;
}

function toConfigDocument(row: RawConfigDocument): ConfigDocument {
  return {
    id: row.id,
    environment: row.environment,
    schemaVersion: row.schema_version,
    configVersion: row.config_version,
    platform: row.platform,
    channel: row.channel,
    status: row.status,
    payloadJson: JSON.parse(row.payload_json) as ConfigDocumentPayload,
    etag: row.etag,
    publishedAt: row.published_at,
    publishedBy: row.published_by,
    supersedesConfigVersion: row.supersedes_config_version,
    createdAt: row.created_at,
  };
}

async function readSingle(statement: D1PreparedStatement) {
  return statement.first<RawConfigDocument>();
}

export async function createDraft(
  db: D1Database,
  input: CreateDraftDocumentInput,
): Promise<ConfigDocument> {
  const id = `cfg_${nanoid()}`;
  const payloadJson = JSON.stringify(input.payloadJson);

  await db
    .prepare(
      `INSERT INTO config_documents (
        id,
        environment,
        schema_version,
        config_version,
        platform,
        channel,
        status,
        payload_json,
        etag
      ) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    )
    .bind(
      id,
      input.environment,
      input.schemaVersion,
      input.configVersion,
      input.platform,
      input.channel,
      payloadJson,
      input.etag,
    )
    .run();

  const created = await findById(db, id);

  if (!created) {
    throw new Error('Config draft was created but could not be loaded.');
  }

  return created;
}

export async function findById(db: D1Database, id: string): Promise<ConfigDocument | null> {
  const row = await readSingle(
    db.prepare(
      `SELECT id, environment, schema_version, config_version, platform, channel, status,
              payload_json, etag, published_at, published_by, supersedes_config_version, created_at
       FROM config_documents
       WHERE id = ?`,
    ).bind(id),
  );

  return row ? toConfigDocument(row) : null;
}

export async function findActiveForSelector(
  db: D1Database,
  selector: ConfigSelector,
): Promise<ConfigDocument | null> {
  const row = await readSingle(
    db.prepare(
      `SELECT id, environment, schema_version, config_version, platform, channel, status,
              payload_json, etag, published_at, published_by, supersedes_config_version, created_at
       FROM config_documents
       WHERE status = 'active'
         AND environment = ?
         AND schema_version = ?
         AND platform = ?
         AND channel = ?
       ORDER BY published_at DESC, created_at DESC
       LIMIT 1`,
    ).bind(selector.environment, selector.schemaVersion, selector.platform, selector.channel),
  );

  return row ? toConfigDocument(row) : null;
}

export async function findByExactVersion(
  db: D1Database,
  selector: ExactConfigSelector,
): Promise<ConfigDocument | null> {
  const row = await readSingle(
    db.prepare(
      `SELECT id, environment, schema_version, config_version, platform, channel, status,
              payload_json, etag, published_at, published_by, supersedes_config_version, created_at
       FROM config_documents
       WHERE environment = ?
         AND schema_version = ?
         AND platform = ?
         AND channel = ?
         AND config_version = ?
       LIMIT 1`,
    ).bind(
      selector.environment,
      selector.schemaVersion,
      selector.platform,
      selector.channel,
      selector.configVersion,
    ),
  );

  return row ? toConfigDocument(row) : null;
}

export async function findPublishedByExactVersion(
  db: D1Database,
  selector: ExactConfigSelector,
): Promise<ConfigDocument | null> {
  const row = await readSingle(
    db.prepare(
      `SELECT id, environment, schema_version, config_version, platform, channel, status,
              payload_json, etag, published_at, published_by, supersedes_config_version, created_at
       FROM config_documents
       WHERE environment = ?
         AND schema_version = ?
         AND platform = ?
         AND channel = ?
         AND config_version = ?
         AND status != 'draft'
       LIMIT 1`,
    ).bind(
      selector.environment,
      selector.schemaVersion,
      selector.platform,
      selector.channel,
      selector.configVersion,
    ),
  );

  return row ? toConfigDocument(row) : null;
}

export async function activate(
  db: D1Database,
  id: string,
  publishedBy: string,
): Promise<ConfigDocument | null> {
  const target = await findById(db, id);

  if (!target) {
    return null;
  }

  const currentActive = await findActiveForSelector(db, target);
  const supersedesConfigVersion =
    currentActive && currentActive.id !== target.id ? currentActive.configVersion : null;
  const publishedAt = new Date().toISOString();

  await db.batch([
    db.prepare(
      `UPDATE config_documents
       SET status = 'archived'
       WHERE status = 'active'
         AND environment = ?
         AND schema_version = ?
         AND platform = ?
         AND channel = ?
         AND id != ?`,
    ).bind(target.environment, target.schemaVersion, target.platform, target.channel, target.id),
    db.prepare(
      `UPDATE config_documents
       SET status = 'active',
           published_at = ?,
           published_by = ?,
           supersedes_config_version = ?
       WHERE id = ?`,
    ).bind(publishedAt, publishedBy, supersedesConfigVersion, target.id),
  ]);

  return findById(db, id);
}

export async function listHistory(
  db: D1Database,
  query: ConfigHistoryQuery,
): Promise<ConfigDocument[]> {
  const result = await db
    .prepare(
      `SELECT id, environment, schema_version, config_version, platform, channel, status,
              payload_json, etag, published_at, published_by, supersedes_config_version, created_at
       FROM config_documents
       WHERE environment = ?
         AND schema_version = ?
         AND platform = ?
         AND channel = ?
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(
      query.environment,
      query.schemaVersion,
      query.platform,
      query.channel,
      query.limit,
      query.offset,
    )
    .all<RawConfigDocument>();

  return (result.results ?? []).map(toConfigDocument);
}