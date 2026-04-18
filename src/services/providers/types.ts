import type { Env } from '../../env';

export type AuthFlow = 'signin' | 'link';
export type AuthProviderName = 'google' | 'microsoft' | 'apple';
export type AuthPurpose = 'signin' | 'cloud_access';

export interface ProviderTokens {
  accessToken: string | null;
  refreshToken: string | null;
  idToken: string | null;
  expiresAt: string | null;
  scopes: string[];
}

export interface ProviderProfile {
  subject: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface AuthorizeUrlInput {
  redirectUri: string;
  state: string;
  purpose: AuthPurpose;
}

export interface ExchangeCodeInput {
  code: string;
  redirectUri: string;
}

export interface RefreshTokensInput {
  refreshToken: string;
  scopes: string[];
}

export interface OAuthProvider {
  readonly name: AuthProviderName;
  readonly identityScopes: string[];
  readonly cloudAccessScopes: string[];
  buildAuthorizeUrl(env: Env, input: AuthorizeUrlInput): string;
  exchangeCode(env: Env, input: ExchangeCodeInput): Promise<ProviderTokens>;
  refreshTokens?(env: Env, input: RefreshTokensInput): Promise<ProviderTokens>;
  fetchProfile(env: Env, tokens: ProviderTokens): Promise<ProviderProfile>;
}