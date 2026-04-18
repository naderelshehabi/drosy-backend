import worker from '../../src/index';

import { ensureSigningKey, seedUser } from '../helpers/auth-fixtures';
import { buildRevenueCatPayload, seedPlan } from '../helpers/subscription-fixtures';
import { getTestEnv, resetPhase2State } from '../helpers/test-env';

describe('subscription queue worker', () => {
  beforeEach(async () => {
    await resetPhase2State();
    await ensureSigningKey();
    await seedPlan({ code: 'pro_monthly', displayName: 'Pro Monthly', sortOrder: 1 });
  });

  it('processes queued subscription webhooks and acknowledges successful messages', async () => {
    const user = await seedUser({ id: 'usr_queue_worker' });
    const ack = vi.fn();
    const retry = vi.fn();

    await worker.queue?.(
      {
        messages: [
          {
            body: {
              source: 'revenuecat',
              payload: buildRevenueCatPayload({
                event: {
                  id: 'rc_evt_queue',
                  type: 'RENEWAL',
                  app_user_id: user.id,
                  original_app_user_id: user.id,
                  original_transaction_id: 'rc_sub_queue',
                  product_id: 'pro_monthly',
                },
              }),
            },
            ack,
            retry,
          },
        ],
      } as unknown as MessageBatch<unknown>,
      getTestEnv(),
    );

    const row = await getTestEnv().DB.prepare(
      `SELECT status
       FROM subscriptions
       WHERE source_provider = 'revenuecat'
         AND source_subscription_id = 'rc_sub_queue'`,
    ).first<{ status: string }>();

    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(row?.status).toBe('active');
  });
});