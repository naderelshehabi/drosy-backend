import { getTestEnv } from './test-env';

interface SeedPlanInput {
  id?: string;
  code: string;
  displayName?: string;
  limits?: Record<string, unknown>;
  isActive?: boolean;
  sortOrder?: number;
}

interface RevenueCatPayloadOverrides {
  event?: Record<string, unknown>;
  event_type?: string;
}

export async function seedPlan(input: SeedPlanInput) {
  const env = getTestEnv();

  await env.DB.prepare(
    `INSERT INTO plans (id, code, display_name, limits_json, is_active, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(code) DO UPDATE SET
       display_name = excluded.display_name,
       limits_json = excluded.limits_json,
       is_active = excluded.is_active,
       sort_order = excluded.sort_order,
       updated_at = excluded.updated_at`,
  )
    .bind(
      input.id ?? `plan_${input.code}`,
      input.code,
      input.displayName ?? input.code,
      JSON.stringify(input.limits ?? { maxDevices: 2 }),
      input.isActive === false ? 0 : 1,
      input.sortOrder ?? 0,
      new Date().toISOString(),
      new Date().toISOString(),
    )
    .run();
}

export function buildRevenueCatPayload(overrides: RevenueCatPayloadOverrides = {}) {
  const now = Date.now();

  return {
    api_version: '1.0',
    event_type: overrides.event_type,
    event: {
      id: 'rc_evt_default',
      type: 'INITIAL_PURCHASE',
      app_user_id: 'usr_test_user',
      original_app_user_id: 'usr_test_user',
      original_transaction_id: 'rc_sub_default',
      product_id: 'pro_monthly',
      entitlement_ids: ['pro_monthly'],
      period_type: 'NORMAL',
      purchased_at_ms: now,
      event_timestamp_ms: now,
      expiration_at_ms: now + 30 * 24 * 60 * 60 * 1000,
      cancel_at_period_end: false,
      environment: 'PRODUCTION',
      ...overrides.event,
    },
  };
}

export async function insertSubscription(input: {
  id?: string;
  userId: string;
  planId?: string;
  sourceProvider?: string;
  sourceSubscriptionId?: string;
  status?: string;
}) {
  const env = getTestEnv();
  const now = new Date().toISOString();

  await env.DB.prepare(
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
      created_at,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      input.id ?? 'sub_test_subscription',
      input.userId,
      input.planId ?? 'plan_free',
      input.sourceProvider ?? 'revenuecat',
      input.userId,
      input.sourceSubscriptionId ?? 'rc_sub_test_subscription',
      input.status ?? 'active',
      now,
      now,
      0,
      null,
      'production',
      now,
      now,
      now,
    )
    .run();
}