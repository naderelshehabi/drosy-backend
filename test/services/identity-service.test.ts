import * as identityRepository from '../../src/repositories/identity-repository';
import * as identityService from '../../src/services/identity-service';
import { googleProvider } from '../../src/services/providers/google';

import { seedUser } from '../helpers/auth-fixtures';
import { getTestEnv, resetPhase2State } from '../helpers/test-env';

describe('identity-service', () => {
  beforeEach(async () => {
    await resetPhase2State();
  });

  it('lists linked identities without encrypted token fields', async () => {
    const user = await seedUser();

    await identityRepository.create(getTestEnv().DB, {
      id: 'ide_google',
      userId: user.id,
      provider: 'google',
      providerSubject: 'google-subject-1',
      email: 'user@example.com',
      scopes: ['openid', 'email'],
      accessTokenEncrypted: 'secret-access',
      refreshTokenEncrypted: 'secret-refresh',
      tokenExpiresAt: '2026-04-17T12:00:00.000Z',
    });

    const identities = await identityService.listIdentities(getTestEnv(), user.id);

    expect(identities).toEqual([
      expect.objectContaining({
        id: 'ide_google',
        provider: 'google',
        email: 'user@example.com',
        scopes: ['openid', 'email'],
      }),
    ]);
    expect(identities[0]).not.toHaveProperty('accessTokenEncrypted');
  });

  it('unlinks an identity when another sign-in identity remains', async () => {
    const user = await seedUser();

    await identityRepository.create(getTestEnv().DB, {
      id: 'ide_google',
      userId: user.id,
      provider: 'google',
      providerSubject: 'google-subject-1',
    });
    await identityRepository.create(getTestEnv().DB, {
      id: 'ide_apple',
      userId: user.id,
      provider: 'apple',
      providerSubject: 'apple-subject-1',
    });

    await identityService.unlinkIdentity(getTestEnv(), user.id, 'ide_google');

    expect(await identityRepository.findById(getTestEnv().DB, 'ide_google')).toBeNull();
  });

  it('rejects unlinking the last remaining identity', async () => {
    const user = await seedUser();

    await identityRepository.create(getTestEnv().DB, {
      id: 'ide_google',
      userId: user.id,
      provider: 'google',
      providerSubject: 'google-subject-1',
    });

    await expect(identityService.unlinkIdentity(getTestEnv(), user.id, 'ide_google')).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
    });
  });

  it('requests cloud scopes when linking for cloud access', async () => {
    const user = await seedUser();
    const result = await identityService.linkIdentity(
      getTestEnv(),
      {
        userId: user.id,
        provider: 'google',
        purpose: 'cloud_access',
        callbackBaseUrl: 'https://example.com',
      },
      { google: googleProvider },
    );
    const url = new URL(result.authorizeUrl);
    const scopes = (url.searchParams.get('scope') ?? '').split(' ');

    expect(scopes).toContain('openid');
    expect(scopes).toContain('https://www.googleapis.com/auth/drive.readonly');
  });
});