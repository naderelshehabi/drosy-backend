import type { Env } from '../env';
import { encryptPrivateKey, generateSigningKeyPair } from '../crypto/signing';
import { generateId } from '../utils/id';

export interface BootstrappedSigningKey {
  id: string;
  purpose: 'access_token';
  algorithm: 'EdDSA';
  publicKey: string;
  privateKeyEncrypted: string;
}

export async function bootstrapSigningKey(
  env: Pick<Env, 'DB' | 'TOKEN_SIGNING_WRAPPING_KEY'>,
): Promise<BootstrappedSigningKey> {
  const id = generateId('key_');
  const keyPair = await generateSigningKeyPair('EdDSA');
  const privateKeyEncrypted = await encryptPrivateKey(keyPair.privateKey, env.TOKEN_SIGNING_WRAPPING_KEY);
  const publicKey = JSON.stringify(keyPair.publicKey);

  await env.DB
    .prepare(
      `INSERT INTO signing_keys (id, purpose, algorithm, public_key, private_key_encrypted, is_active)
       VALUES (?, 'access_token', 'EdDSA', ?, ?, 1)`,
    )
    .bind(id, publicKey, privateKeyEncrypted)
    .run();

  return {
    id,
    purpose: 'access_token',
    algorithm: 'EdDSA',
    publicKey,
    privateKeyEncrypted,
  };
}