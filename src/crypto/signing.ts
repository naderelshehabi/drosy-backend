import { decodeProtectedHeader, importJWK, jwtVerify, SignJWT } from 'jose';
import type { JWK, JWTPayload } from 'jose';

import { decrypt, encrypt } from './encryption';

const textEncoder = new TextEncoder();
const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

export type SigningAlgorithm = 'EdDSA' | 'RS256';

export interface AccessTokenPayload extends JWTPayload {
  sub: string;
  did: string;
  jti: string;
}

export interface SigningKeyPair {
  publicKey: JWK;
  privateKey: JWK;
}

export interface PublicSigningKey {
  id: string;
  algorithm: SigningAlgorithm;
  publicKey: JWK;
}

async function exportKeyPair(keyPair: CryptoKeyPair): Promise<SigningKeyPair> {
  const [publicKey, privateKey] = await Promise.all([
    crypto.subtle.exportKey('jwk', keyPair.publicKey),
    crypto.subtle.exportKey('jwk', keyPair.privateKey),
  ]);

  return {
    publicKey,
    privateKey,
  };
}

function getGenerateKeyAlgorithm(algorithm: SigningAlgorithm): AlgorithmIdentifier | RsaHashedKeyGenParams {
  if (algorithm === 'EdDSA') {
    return { name: 'Ed25519' };
  }

  return {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  };
}

async function importPrivateKey(privateKey: JWK, algorithm: SigningAlgorithm): Promise<CryptoKey | Uint8Array> {
  return importJWK(privateKey, algorithm);
}

async function importPublicKey(publicKey: JWK, algorithm: SigningAlgorithm): Promise<CryptoKey | Uint8Array> {
  return importJWK(publicKey, algorithm);
}

function toTypedPayload(payload: JWTPayload): AccessTokenPayload {
  if (typeof payload.sub !== 'string' || typeof payload.did !== 'string' || typeof payload.jti !== 'string') {
    throw new Error('Access token is missing required claims.');
  }

  return payload as AccessTokenPayload;
}

export async function generateSigningKeyPair(algorithm: SigningAlgorithm): Promise<SigningKeyPair> {
  const keyPair = await crypto.subtle.generateKey(
    getGenerateKeyAlgorithm(algorithm),
    true,
    ['sign', 'verify'],
  );

  return exportKeyPair(keyPair as CryptoKeyPair);
}

export async function encryptPrivateKey(privateKeyJwk: JWK, wrappingKey: string): Promise<string> {
  return encrypt(JSON.stringify(privateKeyJwk), wrappingKey);
}

export async function decryptPrivateKey(encryptedKey: string, wrappingKey: string): Promise<JWK> {
  return JSON.parse(await decrypt(encryptedKey, wrappingKey)) as JWK;
}

export async function signAccessToken(
  payload: Pick<AccessTokenPayload, 'sub' | 'did' | 'jti'>,
  privateKey: JWK,
  keyId: string,
  algorithm: SigningAlgorithm,
): Promise<string> {
  const key = await importPrivateKey(privateKey, algorithm);

  return new SignJWT({ did: payload.did })
    .setProtectedHeader({ alg: algorithm, kid: keyId })
    .setSubject(payload.sub)
    .setJti(payload.jti)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(key);
}

export async function verifyAccessToken(
  token: string,
  publicKeys: PublicSigningKey[],
): Promise<AccessTokenPayload> {
  const protectedHeader = decodeProtectedHeader(token);
  const candidates = protectedHeader.kid
    ? publicKeys.filter((publicKey) => publicKey.id === protectedHeader.kid)
    : publicKeys;

  if (candidates.length === 0) {
    throw new Error('No matching signing key found for access token.');
  }

  let lastError: unknown;

  for (const candidate of candidates) {
    try {
      const key = await importPublicKey(candidate.publicKey, candidate.algorithm);
      const { payload } = await jwtVerify(token, key);

      return toTypedPayload(payload);
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Invalid access token.');
}

export function generateRefreshToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));

  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function hashRefreshToken(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(token)));

  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const ACCESS_TOKEN_TTL = ACCESS_TOKEN_TTL_SECONDS;