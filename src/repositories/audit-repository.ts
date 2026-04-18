import { generateId } from '../utils/id';

export interface AuditLogEntry {
  id: string;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  detailsJson: Record<string, unknown> | null;
  createdAt: string;
}

export interface CreateAuditLogInput {
  actorType: string;
  actorId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  details?: Record<string, unknown> | null;
}

interface RawAuditLogEntry {
  id: string;
  actor_type: string;
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  details_json: string | null;
  created_at: string;
}

function toAuditLogEntry(row: RawAuditLogEntry): AuditLogEntry {
  return {
    id: row.id,
    actorType: row.actor_type,
    actorId: row.actor_id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    detailsJson: row.details_json ? (JSON.parse(row.details_json) as Record<string, unknown>) : null,
    createdAt: row.created_at,
  };
}

export async function create(db: D1Database, input: CreateAuditLogInput): Promise<AuditLogEntry> {
  const id = generateId('aud_');

  await db
    .prepare(
      `INSERT INTO audit_log (id, actor_type, actor_id, action, target_type, target_id, details_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.actorType,
      input.actorId ?? null,
      input.action,
      input.targetType,
      input.targetId ?? null,
      input.details ? JSON.stringify(input.details) : null,
    )
    .run();

  const row = await db
    .prepare(
      `SELECT id, actor_type, actor_id, action, target_type, target_id, details_json, created_at
       FROM audit_log
       WHERE id = ?
       LIMIT 1`,
    )
    .bind(id)
    .first<RawAuditLogEntry>();

  if (!row) {
    throw new Error('Audit log entry was created but could not be loaded.');
  }

  return toAuditLogEntry(row);
}

export async function listForTarget(
  db: D1Database,
  targetType: string,
  targetId: string,
): Promise<AuditLogEntry[]> {
  const result = await db
    .prepare(
      `SELECT id, actor_type, actor_id, action, target_type, target_id, details_json, created_at
       FROM audit_log
       WHERE target_type = ?
         AND target_id = ?
       ORDER BY created_at DESC`,
    )
    .bind(targetType, targetId)
    .all<RawAuditLogEntry>();

  return (result.results ?? []).map(toAuditLogEntry);
}