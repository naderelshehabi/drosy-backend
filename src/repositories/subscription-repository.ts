import { generateId } from '../utils/id';
import type { SubscriptionSource, SubscriptionStatus } from '../schemas/subscription';

export interface PlanRecord {
  id: string;
  code: string;
  displayName: string;
  limits: Record<string, unknown>;
  sortOrder: number;
  isActive: boolean;
}

export interface SubscriptionRecord {
  id: string;
  userId: string;
  planId: string;
  sourceProvider: SubscriptionSource;
  sourceCustomerId: string | null;
  sourceSubscriptionId: string;
  status: SubscriptionStatus;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  trialEnd: string | null;
  environment: string;
  lastEventAt: string | null;
  archivedAt: string | null;
  archivedReason: string | null;
  createdAt: string;
  updatedAt: string;
  planCode: string;
  planDisplayName: string;
  planLimits: Record<string, unknown>;
}

export interface UpsertSubscriptionInput {
  userId: string;
  planId: string;
  sourceProvider: SubscriptionSource;
  sourceCustomerId?: string | null;
  sourceSubscriptionId: string;
  status: SubscriptionStatus;
  currentPeriodStart?: string | null;
  currentPeriodEnd?: string | null;
  cancelAtPeriodEnd?: boolean;
  trialEnd?: string | null;
  environment: string;
  lastEventAt?: string | null;
}

export interface SubscriptionEventRecord {
  id: string;
  subscriptionId: string | null;
  sourceProvider: SubscriptionSource;
  sourceEventId: string;
  eventType: string;
  effectiveAt: string | null;
  payloadJson: Record<string, unknown>;
  receivedAt: string;
  processedAt: string | null;
}

export interface StoreSubscriptionEventInput {
  subscriptionId?: string | null;
  sourceProvider: SubscriptionSource;
  sourceEventId: string;
  eventType: string;
  effectiveAt?: string | null;
  payloadJson: Record<string, unknown>;
}

interface RawPlanRecord {
  id: string;
  code: string;
  display_name: string;
  limits_json: string;
  sort_order: number;
  is_active: number;
}

interface RawSubscriptionRecord {
  id: string;
  user_id: string;
  plan_id: string;
  source_provider: SubscriptionSource;
  source_customer_id: string | null;
  source_subscription_id: string;
  status: SubscriptionStatus;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: number;
  trial_end: string | null;
  environment: string;
  last_event_at: string | null;
  archived_at: string | null;
  archived_reason: string | null;
  created_at: string;
  updated_at: string;
  plan_code: string;
  plan_display_name: string;
  plan_limits_json: string;
}

interface RawSubscriptionEventRecord {
  id: string;
  subscription_id: string | null;
  source_provider: SubscriptionSource;
  source_event_id: string;
  event_type: string;
  effective_at: string | null;
  payload_json: string;
  received_at: string;
  processed_at: string | null;
}

function toPlanRecord(row: RawPlanRecord): PlanRecord {
  return {
    id: row.id,
    code: row.code,
    displayName: row.display_name,
    limits: JSON.parse(row.limits_json) as Record<string, unknown>,
    sortOrder: row.sort_order,
    isActive: row.is_active === 1,
  };
}

function toSubscriptionRecord(row: RawSubscriptionRecord): SubscriptionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    planId: row.plan_id,
    sourceProvider: row.source_provider,
    sourceCustomerId: row.source_customer_id,
    sourceSubscriptionId: row.source_subscription_id,
    status: row.status,
    currentPeriodStart: row.current_period_start,
    currentPeriodEnd: row.current_period_end,
    cancelAtPeriodEnd: row.cancel_at_period_end === 1,
    trialEnd: row.trial_end,
    environment: row.environment,
    lastEventAt: row.last_event_at,
    archivedAt: row.archived_at,
    archivedReason: row.archived_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    planCode: row.plan_code,
    planDisplayName: row.plan_display_name,
    planLimits: JSON.parse(row.plan_limits_json) as Record<string, unknown>,
  };
}

function toSubscriptionEventRecord(row: RawSubscriptionEventRecord): SubscriptionEventRecord {
  return {
    id: row.id,
    subscriptionId: row.subscription_id,
    sourceProvider: row.source_provider,
    sourceEventId: row.source_event_id,
    eventType: row.event_type,
    effectiveAt: row.effective_at,
    payloadJson: JSON.parse(row.payload_json) as Record<string, unknown>,
    receivedAt: row.received_at,
    processedAt: row.processed_at,
  };
}

async function readSubscription(statement: D1PreparedStatement): Promise<SubscriptionRecord | null> {
  const row = await statement.first<RawSubscriptionRecord>();
  return row ? toSubscriptionRecord(row) : null;
}

async function readEventBySourceId(
  db: D1Database,
  sourceProvider: SubscriptionSource,
  sourceEventId: string,
): Promise<SubscriptionEventRecord | null> {
  const row = await db
    .prepare(
      `SELECT id, subscription_id, source_provider, source_event_id, event_type, effective_at, payload_json, received_at, processed_at
       FROM subscription_events
       WHERE source_provider = ?
         AND source_event_id = ?
       LIMIT 1`,
    )
    .bind(sourceProvider, sourceEventId)
    .first<RawSubscriptionEventRecord>();

  return row ? toSubscriptionEventRecord(row) : null;
}

export async function listActivePlans(db: D1Database): Promise<PlanRecord[]> {
  const result = await db
    .prepare(
      `SELECT id, code, display_name, limits_json, sort_order, is_active
       FROM plans
       WHERE is_active = 1
       ORDER BY sort_order ASC, display_name ASC`,
    )
    .all<RawPlanRecord>();

  return (result.results ?? []).map(toPlanRecord);
}

export async function findActivePlanByCodes(db: D1Database, codes: string[]): Promise<PlanRecord | null> {
  const normalizedCodes = Array.from(new Set(codes.map((code) => code.trim()).filter(Boolean)));

  if (normalizedCodes.length === 0) {
    return null;
  }

  const placeholders = normalizedCodes.map(() => '?').join(', ');
  const row = await db
    .prepare(
      `SELECT id, code, display_name, limits_json, sort_order, is_active
       FROM plans
       WHERE is_active = 1
         AND code IN (${placeholders})
       ORDER BY sort_order ASC, display_name ASC
       LIMIT 1`,
    )
    .bind(...normalizedCodes)
    .first<RawPlanRecord>();

  return row ? toPlanRecord(row) : null;
}

export async function findByUser(db: D1Database, userId: string): Promise<SubscriptionRecord | null> {
  return readSubscription(
    db.prepare(
      `SELECT s.id, s.user_id, s.plan_id, s.source_provider, s.source_customer_id, s.source_subscription_id, s.status,
              s.current_period_start, s.current_period_end, s.cancel_at_period_end, s.trial_end, s.environment,
              s.last_event_at, s.archived_at, s.archived_reason, s.created_at, s.updated_at,
              p.code AS plan_code, p.display_name AS plan_display_name, p.limits_json AS plan_limits_json
       FROM subscriptions s
       INNER JOIN plans p ON p.id = s.plan_id
       WHERE s.user_id = ?
         AND s.archived_at IS NULL
       ORDER BY COALESCE(s.last_event_at, s.updated_at, s.created_at) DESC
       LIMIT 1`,
    ).bind(userId),
  );
}

export async function findBySourceId(
  db: D1Database,
  sourceProvider: SubscriptionSource,
  sourceSubscriptionId: string,
): Promise<SubscriptionRecord | null> {
  return readSubscription(
    db.prepare(
      `SELECT s.id, s.user_id, s.plan_id, s.source_provider, s.source_customer_id, s.source_subscription_id, s.status,
              s.current_period_start, s.current_period_end, s.cancel_at_period_end, s.trial_end, s.environment,
              s.last_event_at, s.archived_at, s.archived_reason, s.created_at, s.updated_at,
              p.code AS plan_code, p.display_name AS plan_display_name, p.limits_json AS plan_limits_json
       FROM subscriptions s
       INNER JOIN plans p ON p.id = s.plan_id
       WHERE s.source_provider = ?
         AND s.source_subscription_id = ?
       LIMIT 1`,
    ).bind(sourceProvider, sourceSubscriptionId),
  );
}

export async function upsert(db: D1Database, input: UpsertSubscriptionInput): Promise<SubscriptionRecord> {
  const id = generateId('sub_');
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO subscriptions (
        id,
        user_id,
        plan_id,
        source_provider,
        source_customer_id,
        source_subscription_id,
        status,
        current_period_start,
        current_period_end,
        cancel_at_period_end,
        trial_end,
        environment,
        last_event_at,
        archived_at,
        archived_reason,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
      ON CONFLICT(source_provider, source_subscription_id) DO UPDATE SET
        user_id = excluded.user_id,
        plan_id = excluded.plan_id,
        source_customer_id = excluded.source_customer_id,
        status = excluded.status,
        current_period_start = excluded.current_period_start,
        current_period_end = excluded.current_period_end,
        cancel_at_period_end = excluded.cancel_at_period_end,
        trial_end = excluded.trial_end,
        environment = excluded.environment,
        last_event_at = excluded.last_event_at,
        archived_at = NULL,
        archived_reason = NULL,
        updated_at = excluded.updated_at`,
    )
    .bind(
      id,
      input.userId,
      input.planId,
      input.sourceProvider,
      input.sourceCustomerId ?? null,
      input.sourceSubscriptionId,
      input.status,
      input.currentPeriodStart ?? null,
      input.currentPeriodEnd ?? null,
      input.cancelAtPeriodEnd ? 1 : 0,
      input.trialEnd ?? null,
      input.environment,
      input.lastEventAt ?? null,
      now,
      now,
    )
    .run();

  const subscription = await findBySourceId(db, input.sourceProvider, input.sourceSubscriptionId);

  if (!subscription) {
    throw new Error('Subscription was upserted but could not be loaded.');
  }

  return subscription;
}

export async function storeEvent(
  db: D1Database,
  input: StoreSubscriptionEventInput,
): Promise<{ event: SubscriptionEventRecord; inserted: boolean }> {
  const id = generateId('evt_');
  const result = await db
    .prepare(
      `INSERT INTO subscription_events (
        id,
        subscription_id,
        source_provider,
        source_event_id,
        event_type,
        effective_at,
        payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_provider, source_event_id) DO NOTHING`,
    )
    .bind(
      id,
      input.subscriptionId ?? null,
      input.sourceProvider,
      input.sourceEventId,
      input.eventType,
      input.effectiveAt ?? null,
      JSON.stringify(input.payloadJson),
    )
    .run();

  const event = await readEventBySourceId(db, input.sourceProvider, input.sourceEventId);

  if (!event) {
    throw new Error('Subscription event was stored but could not be loaded.');
  }

  return {
    event,
    inserted: Number(result.meta.changes ?? 0) > 0,
  };
}

export async function markEventProcessed(
  db: D1Database,
  eventId: string,
  subscriptionId?: string | null,
): Promise<void> {
  await db
    .prepare(
      `UPDATE subscription_events
       SET processed_at = ?,
           subscription_id = COALESCE(?, subscription_id)
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), subscriptionId ?? null, eventId)
    .run();
}

export async function findUnprocessedEvents(
  db: D1Database,
  limit: number,
): Promise<SubscriptionEventRecord[]> {
  const result = await db
    .prepare(
      `SELECT id, subscription_id, source_provider, source_event_id, event_type, effective_at, payload_json, received_at, processed_at
       FROM subscription_events
       WHERE processed_at IS NULL
       ORDER BY received_at ASC
       LIMIT ?`,
    )
    .bind(limit)
    .all<RawSubscriptionEventRecord>();

  return (result.results ?? []).map(toSubscriptionEventRecord);
}

export async function archiveByUser(db: D1Database, userId: string, reason: string): Promise<void> {
  const now = new Date().toISOString();

  await db
    .prepare(
      `UPDATE subscriptions
       SET archived_at = COALESCE(archived_at, ?),
           archived_reason = COALESCE(archived_reason, ?),
           updated_at = ?
       WHERE user_id = ?`,
    )
    .bind(now, reason, now, userId)
    .run();
}