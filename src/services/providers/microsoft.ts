import type { Env } from '../../env';

import type {
  AuthorizeUrlInput,
  ExchangeCodeInput,
  OAuthProvider,
  ProviderProfile,
  ProviderTokens,
  RefreshTokensInput,
} from './types';

const MICROSOFT_AUTHORIZE_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const MICROSOFT_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const MICROSOFT_ME_URL = 'https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName';

interface MicrosoftTokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
}

interface MicrosoftProfileResponse {
  id?: string;
  displayName?: string;
  mail?: string;
  userPrincipalName?: string;
}

function buildScopes(input: AuthorizeUrlInput, provider: OAuthProvider): string[] {
  if (input.purpose === 'cloud_access') {
    return [...provider.identityScopes, ...provider.cloudAccessScopes];
  }

  return [...provider.identityScopes];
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

async function exchangeTokenRequest(
  env: Env,
  body: URLSearchParams,
): Promise<ProviderTokens> {
  const response = await fetch(MICROSOFT_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  const data = await readJson<MicrosoftTokenResponse>(response);

  return {
    accessToken: data.access_token ?? null,
    refreshToken: data.refresh_token ?? null,
    idToken: data.id_token ?? null,
    expiresAt: buildTokenExpiry(data.expires_in),
    scopes: data.scope ? data.scope.split(' ').filter(Boolean) : [...microsoftProvider.identityScopes],
  };
}

export const microsoftProvider: OAuthProvider = {
  name: 'microsoft',
  identityScopes: ['openid', 'profile', 'email', 'User.Read'],
  cloudAccessScopes: ['Files.Read', 'offline_access'],
  buildAuthorizeUrl(env: Env, input: AuthorizeUrlInput): string {
    const url = new URL(MICROSOFT_AUTHORIZE_URL);

    url.searchParams.set('client_id', env.MICROSOFT_CLIENT_ID);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('response_mode', 'query');
    url.searchParams.set('scope', buildScopes(input, microsoftProvider).join(' '));
    url.searchParams.set('state', input.state);

    return url.toString();
  },
  async exchangeCode(env: Env, input: ExchangeCodeInput): Promise<ProviderTokens> {
    return exchangeTokenRequest(
      env,
      new URLSearchParams({
        client_id: env.MICROSOFT_CLIENT_ID,
        client_secret: env.MICROSOFT_CLIENT_SECRET,
        code: input.code,
        grant_type: 'authorization_code',
        redirect_uri: input.redirectUri,
      }),
    );
  },
  async refreshTokens(env: Env, input: RefreshTokensInput): Promise<ProviderTokens> {
    return exchangeTokenRequest(
      env,
      new URLSearchParams({
        client_id: env.MICROSOFT_CLIENT_ID,
        client_secret: env.MICROSOFT_CLIENT_SECRET,
        refresh_token: input.refreshToken,
        grant_type: 'refresh_token',
        scope: input.scopes.join(' '),
      }),
    );
  },
  async fetchProfile(_env: Env, tokens: ProviderTokens): Promise<ProviderProfile> {
    if (!tokens.accessToken) {
      throw new Error('Microsoft OAuth response is missing an access token.');
    }

    const response = await fetch(MICROSOFT_ME_URL, {
      headers: {
        Authorization: `Bearer ${tokens.accessToken}`,
      },
    });
    const data = await readJson<MicrosoftProfileResponse>(response);

    if (!data.id) {
      throw new Error('Microsoft profile is missing a subject.');
    }

    return {
      subject: data.id,
      email: data.mail ?? data.userPrincipalName ?? null,
      displayName: data.displayName ?? null,
      avatarUrl: null,
    };
  },
};