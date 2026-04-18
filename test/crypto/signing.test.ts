import { importJWK, SignJWT } from 'jose';

import {
  decryptPrivateKey,
  encryptPrivateKey,
  generateRefreshToken,
  generateSigningKeyPair,
  hashRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from '../../src/crypto/signing';

describe('signing', () => {
  it('signs and verifies access tokens with generated EdDSA keys', async () => {
    const keyPair = await generateSigningKeyPair('EdDSA');
    const token = await signAccessToken(
      {
        sub: 'usr_123',
        did: 'dev_123',
        jti: 'ses_123',
      },
      keyPair.privateKey,
      'key_123',
      'EdDSA',
    );
    const payload = await verifyAccessToken(token, [
      {
        id: 'key_123',
        algorithm: 'EdDSA',
        publicKey: keyPair.publicKey,
      },
    ]);

    expect(payload.sub).toBe('usr_123');
    expect(payload.did).toBe('dev_123');
    expect(payload.jti).toBe('ses_123');
  });

  it('rejects expired access tokens', async () => {
    const keyPair = await generateSigningKeyPair('EdDSA');
    const privateKey = await importJWK(keyPair.privateKey, 'EdDSA');
    const token = await new SignJWT({ did: 'dev_123' })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'key_123' })
      .setSubject('usr_123')
      .setJti('ses_123')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 120)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(privateKey);

    await expect(
      verifyAccessToken(token, [
        {
          id: 'key_123',
          algorithm: 'EdDSA',
          publicKey: keyPair.publicKey,
        },
      ]),
    ).rejects.toThrow();
  });

  it('rejects tokens signed with the wrong key', async () => {
    const signingKeyPair = await generateSigningKeyPair('EdDSA');
    const verificationKeyPair = await generateSigningKeyPair('EdDSA');
    const token = await signAccessToken(
      {
        sub: 'usr_123',
        did: 'dev_123',
        jti: 'ses_123',
      },
      signingKeyPair.privateKey,
      'key_123',
      'EdDSA',
    );

    await expect(
      verifyAccessToken(token, [
        {
          id: 'key_123',
          algorithm: 'EdDSA',
          publicKey: verificationKeyPair.publicKey,
        },
      ]),
    ).rejects.toThrow();
  });

  it('encrypts and decrypts private signing keys', async () => {
    const keyPair = await generateSigningKeyPair('EdDSA');
    const encrypted = await encryptPrivateKey(keyPair.privateKey, 'wrapping-key');
    const decrypted = await decryptPrivateKey(encrypted, 'wrapping-key');

    expect(decrypted.kty).toBe(keyPair.privateKey.kty);
    expect(decrypted.d).toBe(keyPair.privateKey.d);
  });

  it('generates and hashes refresh tokens', async () => {
    const refreshToken = generateRefreshToken();
    const hash = await hashRefreshToken(refreshToken);

    expect(refreshToken).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });
});