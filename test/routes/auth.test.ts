import { createApp } from '../../src/index';
import { verifyAccessTokenForTests } from '../helpers/auth-fixtures';

import { authHeaders, buildDeviceMeta, callApp, ensureSigningKey, issueSessionForUser, seedUser } from '../helpers/auth-fixtures';
import { getTestEnv, resetPhase2State } from '../helpers/test-env';

describe('auth routes', () => {
  beforeEach(async () => {
    await resetPhase2State();
    await ensureSigningKey();
  });

  it('issues a session through the development exchange path', async () => {
    const response = await callApp(
      'https://example.com/v1/auth/exchange',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code: 'dev-code',
          testUserId: 'usr_exchange_test',
          ...buildDeviceMeta({ installationId: 'installation-exchange' }),
        }),
      },
      createApp(),
    );
    const body = (await response.json()) as { accessToken: string; refreshToken: string };
    const payload = await verifyAccessTokenForTests(body.accessToken);

    expect(response.status).toBe(200);
    expect(body.refreshToken).toMatch(/^[0-9a-f]{64}$/);
    expect(payload.sub).toBe('usr_exchange_test');
  });

  it('refreshes a valid session and rotates the refresh token', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id, { installationId: 'installation-a' });
    const response = await callApp(
      'https://example.com/v1/auth/refresh',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: session.refreshToken,
          ...buildDeviceMeta({ installationId: 'installation-a' }),
        }),
      },
      createApp(),
    );
    const body = (await response.json()) as { accessToken: string; refreshToken: string };

    expect(response.status).toBe(200);
    expect(body.refreshToken).not.toBe(session.refreshToken);
  });

  it('rejects invalid refresh tokens', async () => {
    const response = await callApp(
      'https://example.com/v1/auth/refresh',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: 'invalid-token',
          ...buildDeviceMeta({ installationId: 'installation-a' }),
        }),
      },
      createApp(),
    );
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(401);
    expect(body.error).toBe('unauthorized');
  });

  it('logs out the current session', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id, { installationId: 'installation-a' });
    const payload = await verifyAccessTokenForTests(session.accessToken);
    const response = await callApp(
      'https://example.com/v1/auth/logout',
      {
        method: 'POST',
        headers: authHeaders(session.accessToken),
      },
      createApp(),
    );
    const stored = await getTestEnv().DB.prepare(
      `SELECT revoked_at
       FROM sessions
       WHERE id = ?`,
    )
      .bind(payload.jti)
      .first<{ revoked_at: string | null }>();

    expect(response.status).toBe(204);
    expect(stored?.revoked_at).toBeTruthy();
  });

  it('rejects refresh after logout', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id, { installationId: 'installation-a' });

    await callApp(
      'https://example.com/v1/auth/logout',
      {
        method: 'POST',
        headers: authHeaders(session.accessToken),
      },
      createApp(),
    );

    const response = await callApp(
      'https://example.com/v1/auth/refresh',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refreshToken: session.refreshToken,
          ...buildDeviceMeta({ installationId: 'installation-a' }),
        }),
      },
      createApp(),
    );
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(401);
    expect(body.error).toBe('unauthorized');
  });
});