import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';

import { createApp } from '../../src/index';

import { authHeaders, ensureSigningKey, issueSessionForUser, seedUser } from '../helpers/auth-fixtures';
import { buildRevenueCatPayload, insertSubscription, seedPlan } from '../helpers/subscription-fixtures';
import { getTestEnv, resetPhase2State } from '../helpers/test-env';

describe('subscription routes', () => {
  beforeEach(async () => {
    await resetPhase2State();
    await ensureSigningKey();
    await seedPlan({ code: 'pro_monthly', displayName: 'Pro Monthly', sortOrder: 1 });
    await seedPlan({ code: 'archive', displayName: 'Archive', isActive: false, sortOrder: 2 });
  });

  it('returns the authenticated subscription summary', async () => {
    const user = await seedUser({ id: 'usr_route_subscription' });
    const session = await issueSessionForUser(user.id);

    await insertSubscription({
      id: 'sub_route_subscription',
      userId: user.id,
      planId: 'plan_pro_monthly',
      sourceSubscriptionId: 'rc_sub_route_subscription',
      status: 'active',
    });

    const response = await createApp().fetch(
      new Request('https://example.com/v1/me/subscription', {
        headers: authHeaders(session.accessToken),
      }),
      getTestEnv(),
      createExecutionContext(),
    );
    const body = (await response.json()) as { subscription: { userId: string; status: string; plan: { code: string } } };

    expect(response.status).toBe(200);
    expect(body.subscription.userId).toBe(user.id);
    expect(body.subscription.status).toBe('active');
    expect(body.subscription.plan.code).toBe('pro_monthly');
  });

  it('returns active plans publicly', async () => {
    const ctx = createExecutionContext();
    const response = await createApp().fetch(new Request('https://example.com/v1/plans'), getTestEnv(), ctx);

    await waitOnExecutionContext(ctx);

    const body = (await response.json()) as { plans: Array<{ code: string }> };

    expect(response.status).toBe(200);
    expect(body.plans.map((plan) => plan.code)).toEqual(['free', 'pro_monthly']);
  });

  it('accepts RevenueCat webhooks with a valid shared secret and enqueues the payload', async () => {
    const send = vi.fn<Queue<unknown>['send']>().mockResolvedValue({
      metadata: {
        metrics: {
          backlogCount: 0,
          backlogBytes: 0,
        },
      },
    });
    const env = {
      ...getTestEnv(),
      REVENUECAT_WEBHOOK_SECRET: 'secret-token',
      WEBHOOK_QUEUE: {
        send,
      } as unknown as Queue<unknown>,
    };
    const payload = buildRevenueCatPayload({
      event: {
        id: 'rc_evt_route',
        app_user_id: 'usr_route_subscription',
        original_app_user_id: 'usr_route_subscription',
        original_transaction_id: 'rc_sub_route',
        product_id: 'pro_monthly',
      },
    });
    const ctx = createExecutionContext();
    const response = await createApp().fetch(
      new Request('https://example.com/v1/webhooks/subscriptions/revenuecat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-RevenueCat-Webhook-Auth-Token': 'secret-token',
        },
        body: JSON.stringify(payload),
      }),
      env,
      ctx,
    );

    await waitOnExecutionContext(ctx);

    expect(response.status).toBe(200);
    expect(send).toHaveBeenCalledWith({
      source: 'revenuecat',
      payload: expect.objectContaining({
        event: expect.objectContaining({ id: 'rc_evt_route' }),
      }),
    });
  });

  it('rejects RevenueCat webhooks with an invalid shared secret', async () => {
    const send = vi.fn<Queue<unknown>['send']>().mockResolvedValue({
      metadata: {
        metrics: {
          backlogCount: 0,
          backlogBytes: 0,
        },
      },
    });
    const env = {
      ...getTestEnv(),
      REVENUECAT_WEBHOOK_SECRET: 'secret-token',
      WEBHOOK_QUEUE: {
        send,
      } as unknown as Queue<unknown>,
    };
    const ctx = createExecutionContext();
    const response = await createApp().fetch(
      new Request('https://example.com/v1/webhooks/subscriptions/revenuecat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-RevenueCat-Webhook-Auth-Token': 'wrong-token',
        },
        body: JSON.stringify(buildRevenueCatPayload()),
      }),
      env,
      ctx,
    );

    await waitOnExecutionContext(ctx);

    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(401);
    expect(body.error).toBe('unauthorized');
    expect(send).not.toHaveBeenCalled();
  });
});