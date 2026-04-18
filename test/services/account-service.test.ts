import * as accountService from '../../src/services/account-service';
import * as auditRepository from '../../src/repositories/audit-repository';
import * as deviceRepository from '../../src/repositories/device-repository';
import * as userRepository from '../../src/repositories/user-repository';

import { buildDeviceMeta, ensureSigningKey, seedUser } from '../helpers/auth-fixtures';
import { getTestEnv, resetPhase2State } from '../helpers/test-env';
import * as sessionService from '../../src/services/session-service';

describe('account-service', () => {
  beforeEach(async () => {
    await resetPhase2State();
    await ensureSigningKey();
  });

  it('gets and updates a user profile', async () => {
    const user = await seedUser();
    const profile = await accountService.getProfile(getTestEnv(), user.id);
    const updated = await accountService.updateProfile(getTestEnv(), user.id, {
      displayName: 'Updated User',
    });
    const auditEntries = await auditRepository.listForTarget(getTestEnv().DB, 'user', user.id);

    expect(profile.id).toBe(user.id);
    expect(updated.displayName).toBe('Updated User');
    expect(auditEntries[0]?.action).toBe('profile_updated');
  });

  it('archives the account, deactivates devices, revokes sessions, and retains subscriptions', async () => {
    const user = await seedUser();

    await sessionService.issueSession(getTestEnv(), {
      userId: user.id,
      deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
    });

    await getTestEnv().DB.prepare(
      `INSERT INTO subscriptions (
        id,
        user_id,
        plan_id,
        source_provider,
        source_subscription_id,
        status,
        created_at,
        updated_at
      ) VALUES (?, ?, 'plan_free', 'revenuecat', ?, 'active', ?, ?)`,
    )
      .bind('sub_test', user.id, 'rc_sub_123', new Date().toISOString(), new Date().toISOString())
      .run();

    await accountService.deleteAccount(getTestEnv(), user.id);

    const deletedUser = await getTestEnv().DB.prepare(
      `SELECT deleted_at, archived_at
       FROM users
       WHERE id = ?`,
    )
      .bind(user.id)
      .first<{ deleted_at: string | null; archived_at: string | null }>();
    const activeDevices = await deviceRepository.listActive(getTestEnv().DB, user.id);
    const sessions = await getTestEnv().DB.prepare(
      `SELECT revoked_at
       FROM sessions
       WHERE user_id = ?`,
    )
      .bind(user.id)
      .all<{ revoked_at: string | null }>();
    const subscription = await getTestEnv().DB.prepare(
      `SELECT archived_at, archived_reason
       FROM subscriptions
       WHERE id = 'sub_test'`,
    ).first<{ archived_at: string | null; archived_reason: string | null }>();
    const auditEntries = await auditRepository.listForTarget(getTestEnv().DB, 'user', user.id);

    expect(deletedUser?.deleted_at).toBeTruthy();
    expect(deletedUser?.archived_at).toBeTruthy();
    expect(activeDevices).toHaveLength(0);
    expect((sessions.results ?? []).every((session) => Boolean(session.revoked_at))).toBe(true);
    expect(subscription?.archived_at).toBeTruthy();
    expect(subscription?.archived_reason).toBe('account_deleted');
    expect(auditEntries.some((entry) => entry.action === 'account_deleted')).toBe(true);
    expect(await userRepository.findById(getTestEnv().DB, user.id)).toBeNull();
  });
});