import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT } from 'jose';

import type { Env } from '../../env';

import type { AuthorizeUrlInput, ExchangeCodeInput, OAuthProvider, ProviderProfile, ProviderTokens } from './types';

const APPLE_AUTHORIZE_URL = 'https://appleid.apple.com/auth/authorize';
const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
const appleJwks = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));

interface AppleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
}

interface AppleIdTokenClaims {
  sub?: string;
  email?: string;
}

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    throw new Error(`OAuth provider request failed with status ${response.status}.`);
  }

  return response.json<T>();
}

function buildTokenExpiry(expiresIn?: number): string | null {
  if (!expiresIn || !Number.isFinite(expiresIn)) {
    return null;
  }

  return new Date(Date.now() + expiresIn * 1000).toISOString();
}

async function buildClientSecret(env: Env): Promise<string> {
  const privateKey = await importPKCS8(env.APPLE_PRIVATE_KEY, 'ES256');
  const now = Math.floor(Date.now() / 1000);

  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: env.APPLE_KEY_ID })
    .setIssuer(env.APPLE_TEAM_ID)
    .setSubject(env.APPLE_CLIENT_ID)
    .setAudience('https://appleid.apple.com')
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
}

export const appleProvider: OAuthProvider = {
  name: 'apple',
  identityScopes: ['name', 'email'],
  cloudAccessScopes: [],
  buildAuthorizeUrl(env: Env, input: AuthorizeUrlInput): string {
    const url = new URL(APPLE_AUTHORIZE_URL);

    url.searchParams.set('client_id', env.APPLE_CLIENT_ID);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('response_mode', 'query');
    url.searchParams.set('scope', appleProvider.identityScopes.join(' '));
    url.searchParams.set('state', input.state);

    return url.toString();
  },
  async exchangeCode(env: Env, input: ExchangeCodeInput): Promise<ProviderTokens> {
    const response = await fetch(APPLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: env.APPLE_CLIENT_ID,
        client_secret: await buildClientSecret(env),
        code: input.code,
        grant_type: 'authorization_code',
        redirect_uri: input.redirectUri,
      }),
    });
    const data = await readJson<AppleTokenResponse>(response);

    return {
      accessToken: data.access_token ?? null,
      refreshToken: data.refresh_token ?? null,
      idToken: data.id_token ?? null,
      expiresAt: buildTokenExpiry(data.expires_in),
      scopes: [...appleProvider.identityScopes],
    };
  },
  async fetchProfile(env: Env, tokens: ProviderTokens): Promise<ProviderProfile> {
    if (!tokens.idToken) {
      throw new Error('Apple OAuth response is missing an id_token.');
    }

    const { payload } = await jwtVerify(tokens.idToken, appleJwks, {
      issuer: 'https://appleid.apple.com',
      audience: env.APPLE_CLIENT_ID,
    });
    const claims = payload as AppleIdTokenClaims;

    if (!claims.sub) {
      throw new Error('Apple id_token is missing a subject.');
    }

    return {
      subject: claims.sub,
      email: claims.email ?? null,
      displayName: null,
      avatarUrl: null,
    };
  },
};