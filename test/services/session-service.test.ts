import { AuthenticationError } from '../../src/middleware/errors';
import * as deviceRepository from '../../src/repositories/device-repository';
import * as sessionRepository from '../../src/repositories/session-repository';
import * as sessionService from '../../src/services/session-service';

import {
  buildDeviceMeta,
  ensureSigningKey,
  seedUser,
  verifyAccessTokenForTests,
} from '../helpers/auth-fixtures';
import { getTestEnv, resetPhase2State } from '../helpers/test-env';

describe('session-service', () => {
  beforeEach(async () => {
    await resetPhase2State();
    await ensureSigningKey();
  });

  it('issues a session and returns a valid JWT', async () => {
    const user = await seedUser();
    const tokens = await sessionService.issueSession(getTestEnv(), {
      userId: user.id,
      deviceMeta: buildDeviceMeta(),
    });
    const payload = await verifyAccessTokenForTests(tokens.accessToken);

    expect(tokens.refreshToken).toMatch(/^[0-9a-f]{64}$/);
    expect(tokens.expiresIn).toBe(900);
    expect(payload.sub).toBe(user.id);
    expect(payload.did).toMatch(/^dev_/);
  });

  it('enforces the free-plan device limit', async () => {
    const user = await seedUser();

    await sessionService.issueSession(getTestEnv(), {
      userId: user.id,
      deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
    });

    await expect(
      sessionService.issueSession(getTestEnv(), {
        userId: user.id,
        deviceMeta: buildDeviceMeta({ installationId: 'installation-b', deviceName: 'Tablet' }),
      }),
    ).rejects.toMatchObject({
      name: 'DeviceLimitExceededError',
      status: 409,
      details: {
        devices: expect.arrayContaining([
          expect.objectContaining({
            installationId: 'installation-a',
          }),
        ]),
      },
    });
  });

  it('rolls back device reactivation when the device limit is exceeded', async () => {
    const user = await seedUser();

    await sessionService.issueSession(getTestEnv(), {
      userId: user.id,
      deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
    });

    const firstDevice = (await deviceRepository.listActive(getTestEnv().DB, user.id))[0];

    expect(firstDevice).toBeTruthy();

    await deviceRepository.deactivate(getTestEnv().DB, firstDevice!.id);
    await sessionRepository.revokeAllForDevice(getTestEnv().DB, firstDevice!.id);

    await sessionService.issueSession(getTestEnv(), {
      userId: user.id,
      deviceMeta: buildDeviceMeta({ installationId: 'installation-b', deviceName: 'Tablet' }),
    });

    await expect(
      sessionService.issueSession(getTestEnv(), {
        userId: user.id,
        deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
      }),
    ).rejects.toMatchObject({
      name: 'DeviceLimitExceededError',
      status: 409,
    });

    const activeDevices = await deviceRepository.listActive(getTestEnv().DB, user.id);

    expect(activeDevices).toHaveLength(1);
    expect(activeDevices[0]?.installationId).toBe('installation-b');
  });

  it('revokes the prior session when the same device signs in again', async () => {
    const user = await seedUser();
    const deviceMeta = buildDeviceMeta({ installationId: 'installation-a' });
    const first = await sessionService.issueSession(getTestEnv(), {
      userId: user.id,
      deviceMeta,
    });
    const firstPayload = await verifyAccessTokenForTests(first.accessToken);

    await sessionService.issueSession(getTestEnv(), {
      userId: user.id,
      deviceMeta,
    });

    const revoked = await sessionRepository.findById(getTestEnv().DB, firstPayload.jti);

    expect(revoked?.revokedAt).toBeTruthy();
  });

  it('rotates refresh tokens and invalidates the old token', async () => {
    const user = await seedUser();
    const issued = await sessionService.issueSession(getTestEnv(), {
      userId: user.id,
      deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
    });
    const refreshed = await sessionService.refreshSession(getTestEnv(), {
      refreshToken: issued.refreshToken,
      deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
    });

    expect(refreshed.refreshToken).not.toBe(issued.refreshToken);

    await expect(
      sessionService.refreshSession(getTestEnv(), {
        refreshToken: issued.refreshToken,
        deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
      }),
    ).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('rejects refresh for a revoked session', async () => {
    const user = await seedUser();
    const issued = await sessionService.issueSession(getTestEnv(), {
      userId: user.id,
      deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
    });
    const payload = await verifyAccessTokenForTests(issued.accessToken);

    await sessionService.revokeSession(getTestEnv(), payload.jti);

    await expect(
      sessionService.refreshSession(getTestEnv(), {
        refreshToken: issued.refreshToken,
        deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
      }),
    ).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('rejects refresh for an expired session', async () => {
    const user = await seedUser();
    const issued = await sessionService.issueSession(getTestEnv(), {
      userId: user.id,
      deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
    });
    const refreshTokenHash = await import('../../src/crypto/signing').then((module) =>
      module.hashRefreshToken(issued.refreshToken),
    );

    await getTestEnv().DB.prepare(
      `UPDATE sessions
       SET expires_at = ?
       WHERE refresh_token_hash = ?`,
    )
      .bind(new Date(Date.now() - 60_000).toISOString(), refreshTokenHash)
      .run();

    await expect(
      sessionService.refreshSession(getTestEnv(), {
        refreshToken: issued.refreshToken,
        deviceMeta: buildDeviceMeta({ installationId: 'installation-a' }),
      }),
    ).rejects.toBeInstanceOf(AuthenticationError);
  });
});