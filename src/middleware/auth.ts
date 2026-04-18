import type { MiddlewareHandler } from 'hono';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';

import { verifyAccessToken } from '../crypto/signing';
import type { AppBindings, Env, SupabaseAdminClaims } from '../env';
import { AuthenticationError, ForbiddenError } from './errors';

type TokenVerifier = (token: string, env: Env) => Promise<SupabaseAdminClaims>;

interface RequireAdminSupabaseOptions {
  verifyToken?: TokenVerifier;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getSupabaseIssuer(projectUrl: string): string {
  return new URL('/auth/v1', projectUrl).toString().replace(/\/$/, '');
}

function getJwks(projectUrl: string) {
  const issuer = getSupabaseIssuer(projectUrl);
  const jwksUrl = `${issuer}/.well-known/jwks.json`;

  if (!jwksCache.has(jwksUrl)) {
    jwksCache.set(jwksUrl, createRemoteJWKSet(new URL(jwksUrl)));
  }

  return jwksCache.get(jwksUrl)!;
}

function toAdminClaims(payload: JWTPayload): SupabaseAdminClaims {
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new AuthenticationError('Supabase token is missing a subject claim.');
  }

  return payload as SupabaseAdminClaims;
}

function getRoles(claims: SupabaseAdminClaims): string[] {
  const roles = claims.app_metadata?.roles;

  if (Array.isArray(roles)) {
    return roles.filter((role): role is string => typeof role === 'string');
  }

  if (typeof roles === 'string') {
    return [roles];
  }

  return [];
}

function parseBearerToken(authorization?: string): string {
  if (!authorization) {
    throw new AuthenticationError('Missing Authorization bearer token.');
  }

  const [scheme, token] = authorization.split(' ');

  if (scheme !== 'Bearer' || !token) {
    throw new AuthenticationError('Authorization header must use Bearer token format.');
  }

  return token;
}

interface RawSigningKey {
  id: string;
  algorithm: 'EdDSA' | 'RS256';
  public_key: string;
}

async function loadActivePublicKeys(env: Env) {
  const result = await env.DB.prepare(
    `SELECT id, algorithm, public_key
     FROM signing_keys
     WHERE purpose = 'access_token'
       AND is_active = 1
     ORDER BY created_at DESC`,
  ).all<RawSigningKey>();

  return (result.results ?? []).map((row) => ({
    id: row.id,
    algorithm: row.algorithm,
    publicKey: JSON.parse(row.public_key) as Parameters<typeof verifyAccessToken>[1][number]['publicKey'],
  }));
}

export async function verifySupabaseAccessToken(token: string, env: Env): Promise<SupabaseAdminClaims> {
  const issuer = getSupabaseIssuer(env.SUPABASE_PROJECT_URL);
  const jwks = getJwks(env.SUPABASE_PROJECT_URL);

  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience: env.SUPABASE_JWT_AUDIENCE,
    });

    return toAdminClaims(payload);
  } catch {
    throw new AuthenticationError('Invalid Supabase access token.');
  }
}

export type { TokenVerifier };

export function createRequireAdminSupabase(
  options: RequireAdminSupabaseOptions = {},
): MiddlewareHandler<AppBindings> {
  const verifyToken = options.verifyToken ?? verifySupabaseAccessToken;

  return async (c, next) => {
    const token = parseBearerToken(c.req.header('Authorization'));
    let claims: SupabaseAdminClaims;

    try {
      claims = await verifyToken(token, c.env);
    } catch (error) {
      if (error instanceof AuthenticationError || error instanceof ForbiddenError) {
        throw error;
      }

      throw new AuthenticationError('Invalid Supabase access token.');
    }

    const roles = getRoles(claims);

    if (!roles.includes('admin')) {
      throw new ForbiddenError('Authenticated user is not an admin.');
    }

    c.set('adminClaims', claims);
    c.set('userId', claims.sub);

    await next();
  };
}

export const requireAdminSupabase = createRequireAdminSupabase();

export const requireAuth: MiddlewareHandler<AppBindings> = async (c, next) => {
  const token = parseBearerToken(c.req.header('Authorization'));
  const publicKeys = await loadActivePublicKeys(c.env);

  if (publicKeys.length === 0) {
    throw new AuthenticationError('No active Drosy signing keys are configured.');
  }

  try {
    const payload = await verifyAccessToken(token, publicKeys);

    c.set('userId', payload.sub);
    c.set('deviceId', payload.did);
    c.set('sessionId', payload.jti);

    await next();
  } catch {
    throw new AuthenticationError('Invalid Drosy access token.');
  }
};