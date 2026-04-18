import * as subscriptionRepository from '../../src/repositories/subscription-repository';
import * as subscriptionService from '../../src/services/subscription-service';

import { ensureSigningKey, seedUser } from '../helpers/auth-fixtures';
import { buildRevenueCatPayload, seedPlan } from '../helpers/subscription-fixtures';
import { getTestEnv, resetPhase2State } from '../helpers/test-env';

describe('subscription-service', () => {
  beforeEach(async () => {
    await resetPhase2State();
    await ensureSigningKey();
    await seedPlan({ code: 'pro_monthly', displayName: 'Pro Monthly', sortOrder: 1 });
  });

  it('stores webhook events idempotently and returns the normalized subscription summary', async () => {
    const user = await seedUser({ id: 'usr_subscription_service' });
    const payload = buildRevenueCatPayload({
      event: {
        id: 'rc_evt_trial',
        app_user_id: user.id,
        original_app_user_id: user.id,
        original_transaction_id: 'rc_sub_trial',
        product_id: 'pro_monthly',
        period_type: 'TRIAL',
      },
    });

    const first = await subscriptionService.processWebhookEvent(getTestEnv(), 'revenuecat', payload);
    const second = await subscriptionService.processWebhookEvent(getTestEnv(), 'revenuecat', payload);
    const events = await getTestEnv().DB.prepare(
      `SELECT COUNT(*) AS count
       FROM subscription_events
       WHERE source_provider = 'revenuecat'
         AND source_event_id = 'rc_evt_trial'`,
    ).first<{ count: number | string }>();
    const summary = await subscriptionService.getSubscription(getTestEnv(), user.id);

    expect(first).toEqual({ duplicate: false, processed: true, status: 'trialing' });
    expect(second).toEqual({ duplicate: true, processed: true });
    expect(Number(events?.count ?? 0)).toBe(1);
    expect(summary).toEqual(
      expect.objectContaining({
        userId: user.id,
        status: 'trialing',
        plan: expect.objectContaining({ code: 'pro_monthly', displayName: 'Pro Monthly' }),
        source: expect.objectContaining({ provider: 'revenuecat', sourceSubscriptionId: 'rc_sub_trial' }),
      }),
    );
  });

  it('normalizes RevenueCat lifecycle transitions into Drosy subscription statuses', async () => {
    const user = await seedUser({ id: 'usr_subscription_transitions' });

    const cases = [
      { eventId: 'rc_evt_1', type: 'INITIAL_PURCHASE', periodType: 'TRIAL', expected: 'trialing' },
      { eventId: 'rc_evt_2', type: 'RENEWAL', periodType: 'NORMAL', expected: 'active' },
      { eventId: 'rc_evt_3', type: 'CANCELLATION', periodType: 'NORMAL', expected: 'canceled' },
      { eventId: 'rc_evt_4', type: 'BILLING_ISSUE', periodType: 'NORMAL', expected: 'grace_period' },
      { eventId: 'rc_evt_5', type: 'SUBSCRIPTION_ON_HOLD', periodType: 'NORMAL', expected: 'on_hold' },
      { eventId: 'rc_evt_6', type: 'RENEWAL', periodType: 'NORMAL', expected: 'active' },
      { eventId: 'rc_evt_7', type: 'SUBSCRIPTION_PAUSED', periodType: 'NORMAL', expected: 'paused' },
      { eventId: 'rc_evt_8', type: 'EXPIRATION', periodType: 'NORMAL', expected: 'expired' },
    ] as const;

    for (const testCase of cases) {
      const result = await subscriptionService.processWebhookEvent(
        getTestEnv(),
        'revenuecat',
        buildRevenueCatPayload({
          event: {
            id: testCase.eventId,
            type: testCase.type,
            app_user_id: user.id,
            original_app_user_id: user.id,
            original_transaction_id: 'rc_sub_transitions',
            product_id: 'pro_monthly',
            period_type: testCase.periodType,
            cancel_at_period_end: testCase.type === 'CANCELLATION',
          },
        }),
      );
      const subscription = await subscriptionRepository.findBySourceId(
        getTestEnv().DB,
        'revenuecat',
        'rc_sub_transitions',
      );

      expect(result.status).toBe(testCase.expected);
      expect(subscription?.status).toBe(testCase.expected);
    }
  });

  it('reconciles previously stored unprocessed events', async () => {
    const user = await seedUser({ id: 'usr_subscription_reconcile' });
    const payload = buildRevenueCatPayload({
      event: {
        id: 'rc_evt_reconcile',
        type: 'RENEWAL',
        app_user_id: user.id,
        original_app_user_id: user.id,
        original_transaction_id: 'rc_sub_reconcile',
        product_id: 'pro_monthly',
      },
    });

    await subscriptionRepository.storeEvent(getTestEnv().DB, {
      sourceProvider: 'revenuecat',
      sourceEventId: 'rc_evt_reconcile',
      eventType: 'RENEWAL',
      effectiveAt: new Date().toISOString(),
      payloadJson: payload,
    });

    const result = await subscriptionService.reconcile(getTestEnv());
    const subscription = await subscriptionRepository.findBySourceId(
      getTestEnv().DB,
      'revenuecat',
      'rc_sub_reconcile',
    );

    expect(result.processedCount).toBe(1);
    expect(result.pendingCount).toBe(0);
    expect(subscription?.status).toBe('active');
  });
});