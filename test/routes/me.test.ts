import { createApp } from '../../src/index';
import { encrypt } from '../../src/crypto/encryption';
import * as identityRepository from '../../src/repositories/identity-repository';
import type { OAuthProvider } from '../../src/services/providers/types';

import { authHeaders, buildDeviceMeta, callApp, ensureSigningKey, issueSessionForUser, seedUser } from '../helpers/auth-fixtures';
import { getTestEnv, resetPhase2State } from '../helpers/test-env';

describe('me routes', () => {
  beforeEach(async () => {
    await resetPhase2State();
    await ensureSigningKey();
  });

  it('returns the authenticated profile', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id);
    const response = await callApp(
      'https://example.com/v1/me',
      {
        headers: authHeaders(session.accessToken),
      },
      createApp(),
    );
    const body = (await response.json()) as { profile: { id: string; email: string } };

    expect(response.status).toBe(200);
    expect(body.profile.id).toBe(user.id);
    expect(body.profile.email).toBe('test@example.com');
  });

  it('returns 401 for unauthenticated profile requests', async () => {
    const response = await callApp('https://example.com/v1/me', undefined, createApp());
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(401);
    expect(body.error).toBe('unauthorized');
  });

  it('updates the authenticated profile', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id);
    const response = await callApp(
      'https://example.com/v1/me',
      {
        method: 'PATCH',
        headers: authHeaders(session.accessToken, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({ displayName: 'Renamed User' }),
      },
      createApp(),
    );
    const body = (await response.json()) as { profile: { displayName: string } };

    expect(response.status).toBe(200);
    expect(body.profile.displayName).toBe('Renamed User');
  });

  it('archives the account and preserves retained subscription data', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id);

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
      .bind('sub_me_test', user.id, 'rc_sub_me', new Date().toISOString(), new Date().toISOString())
      .run();

    const response = await callApp(
      'https://example.com/v1/me',
      {
        method: 'DELETE',
        headers: authHeaders(session.accessToken),
      },
      createApp(),
    );
    const deletedUser = await getTestEnv().DB.prepare(
      `SELECT deleted_at, archived_at
       FROM users
       WHERE id = ?`,
    )
      .bind(user.id)
      .first<{ deleted_at: string | null; archived_at: string | null }>();
    const subscription = await getTestEnv().DB.prepare(
      `SELECT archived_at, archived_reason
       FROM subscriptions
       WHERE id = 'sub_me_test'`,
    ).first<{ archived_at: string | null; archived_reason: string | null }>();

    expect(response.status).toBe(204);
    expect(deletedUser?.deleted_at).toBeTruthy();
    expect(deletedUser?.archived_at).toBeTruthy();
    expect(subscription?.archived_at).toBeTruthy();
    expect(subscription?.archived_reason).toBe('account_deleted');
  });

  it('lists active devices for the authenticated user', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id, { installationId: 'installation-a' });
    const response = await callApp(
      'https://example.com/v1/me/devices',
      {
        headers: authHeaders(session.accessToken),
      },
      createApp(),
    );
    const body = (await response.json()) as { devices: Array<{ installationId: string }> };

    expect(response.status).toBe(200);
    expect(body.devices).toHaveLength(1);
    expect(body.devices[0]?.installationId).toBe('installation-a');
  });

  it('lists linked identities for the authenticated user', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id);

    await identityRepository.create(getTestEnv().DB, {
      id: 'ide_google',
      userId: user.id,
      provider: 'google',
      providerSubject: 'google-subject-1',
      email: 'test@example.com',
      scopes: ['openid', 'email'],
    });

    const response = await callApp(
      'https://example.com/v1/me/identities',
      {
        headers: authHeaders(session.accessToken),
      },
      createApp(),
    );
    const body = (await response.json()) as { identities: Array<{ id: string; provider: string }> };

    expect(response.status).toBe(200);
    expect(body.identities).toEqual([
      expect.objectContaining({ id: 'ide_google', provider: 'google' }),
    ]);
  });

  it('returns the decrypted provider token for a linked identity', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id);

    await identityRepository.create(getTestEnv().DB, {
      id: 'ide_google',
      userId: user.id,
      provider: 'google',
      providerSubject: 'google-subject-1',
      email: 'test@example.com',
      scopes: ['openid', 'email', 'https://www.googleapis.com/auth/drive.readonly'],
      accessTokenEncrypted: await encrypt('google-access-token', getTestEnv().PROVIDER_TOKEN_ENCRYPTION_KEY),
      tokenExpiresAt: '2030-01-01T00:00:00.000Z',
    });

    const response = await callApp(
      'https://example.com/v1/me/provider-tokens/google',
      {
        headers: authHeaders(session.accessToken),
      },
      createApp(),
    );
    const body = (await response.json()) as {
      accessToken: string;
      scopes: string[];
      tokenExpiresAt: string | null;
    };

    expect(response.status).toBe(200);
    expect(body.accessToken).toBe('google-access-token');
    expect(body.scopes).toEqual([
      'openid',
      'email',
      'https://www.googleapis.com/auth/drive.readonly',
    ]);
    expect(body.tokenExpiresAt).toBe('2030-01-01T00:00:00.000Z');
  });

  it('refreshes an expired provider token before returning it', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id);

    await identityRepository.create(getTestEnv().DB, {
      id: 'ide_google',
      userId: user.id,
      provider: 'google',
      providerSubject: 'google-subject-1',
      email: 'test@example.com',
      scopes: ['openid', 'email', 'https://www.googleapis.com/auth/drive.readonly'],
      accessTokenEncrypted: await encrypt('expired-access-token', getTestEnv().PROVIDER_TOKEN_ENCRYPTION_KEY),
      refreshTokenEncrypted: await encrypt('refresh-token-1', getTestEnv().PROVIDER_TOKEN_ENCRYPTION_KEY),
      tokenExpiresAt: new Date(Date.now() - 60_000).toISOString(),
    });

    const oauthProvider: OAuthProvider = {
      name: 'google',
      identityScopes: ['openid', 'email', 'profile'],
      cloudAccessScopes: ['https://www.googleapis.com/auth/drive.readonly'],
      buildAuthorizeUrl() {
        throw new Error('not used');
      },
      async exchangeCode() {
        throw new Error('not used');
      },
      async refreshTokens(_env, input) {
        expect(input.refreshToken).toBe('refresh-token-1');
        expect(input.scopes).toContain('https://www.googleapis.com/auth/drive.readonly');

        return {
          accessToken: 'fresh-access-token',
          refreshToken: 'refresh-token-2',
          idToken: null,
          expiresAt: '2031-01-01T00:00:00.000Z',
          scopes: input.scopes,
        };
      },
      async fetchProfile() {
        throw new Error('not used');
      },
    };

    const response = await callApp(
      'https://example.com/v1/me/provider-tokens/google',
      {
        headers: authHeaders(session.accessToken),
      },
      createApp({ oauthProviders: { google: oauthProvider } }),
    );
    const body = (await response.json()) as {
      accessToken: string;
      scopes: string[];
      tokenExpiresAt: string | null;
    };
    const storedIdentity = await identityRepository.findById(getTestEnv().DB, 'ide_google');

    expect(response.status).toBe(200);
    expect(body.accessToken).toBe('fresh-access-token');
    expect(body.tokenExpiresAt).toBe('2031-01-01T00:00:00.000Z');
    expect(storedIdentity?.tokenExpiresAt).toBe('2031-01-01T00:00:00.000Z');
    expect(storedIdentity?.refreshTokenEncrypted).not.toBeNull();
  });

  it('rejects unlinking the last linked identity', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id);

    await identityRepository.create(getTestEnv().DB, {
      id: 'ide_google',
      userId: user.id,
      provider: 'google',
      providerSubject: 'google-subject-1',
    });

    const response = await callApp(
      'https://example.com/v1/me/identities/ide_google',
      {
        method: 'DELETE',
        headers: authHeaders(session.accessToken),
      },
      createApp(),
    );
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(409);
    expect(body.error).toBe('conflict');
  });

  it('deactivates a device and revokes its sessions', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id, { installationId: 'installation-a' });
    const devicesResponse = await callApp(
      'https://example.com/v1/me/devices',
      {
        headers: authHeaders(session.accessToken),
      },
      createApp(),
    );
    const devicesBody = (await devicesResponse.json()) as { devices: Array<{ id: string }> };
    const deviceId = devicesBody.devices[0]?.id;

    const response = await callApp(
      `https://example.com/v1/me/devices/${deviceId}`,
      {
        method: 'DELETE',
        headers: authHeaders(session.accessToken),
      },
      createApp(),
    );
    const device = await getTestEnv().DB.prepare(
      `SELECT is_active
       FROM devices
       WHERE id = ?`,
    )
      .bind(deviceId)
      .first<{ is_active: number }>();
    const sessions = await getTestEnv().DB.prepare(
      `SELECT revoked_at
       FROM sessions
       WHERE device_id = ?`,
    )
      .bind(deviceId)
      .all<{ revoked_at: string | null }>();

    expect(response.status).toBe(204);
    expect(device?.is_active).toBe(0);
    expect((sessions.results ?? []).every((item) => Boolean(item.revoked_at))).toBe(true);
  });
});