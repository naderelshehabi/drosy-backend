import { decrypt, encrypt } from '../crypto/encryption';
import type { Env } from '../env';
import { ConflictError, NotFoundError } from '../middleware/errors';
import * as auditRepository from '../repositories/audit-repository';
import * as identityRepository from '../repositories/identity-repository';
import type { AuthProvider, AuthPurpose } from '../schemas/auth';
import { resolveOAuthProviders, type OAuthProviderRegistry } from './providers';
import * as authService from './auth-service';

const PROVIDER_TOKEN_REFRESH_BUFFER_MS = 60 * 1000;

export interface ListIdentityResult {
  id: string;
  provider: string;
  email: string | null;
  scopes: string[];
  tokenExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderTokenResult {
  accessToken: string;
  scopes: string[];
  tokenExpiresAt: string | null;
}

export interface LinkIdentityInput {
  userId: string;
  provider: AuthProvider;
  purpose?: AuthPurpose;
  callbackBaseUrl: string;
}

export async function listIdentities(env: Env, userId: string): Promise<ListIdentityResult[]> {
  const identities = await identityRepository.listByUser(env.DB, userId);

  return identities.map((identity) => ({
    id: identity.id,
    provider: identity.provider,
    email: identity.email,
    scopes: identity.scopes,
    tokenExpiresAt: identity.tokenExpiresAt,
    createdAt: identity.createdAt,
    updatedAt: identity.updatedAt,
  }));
}

export async function getProviderToken(
  env: Env,
  userId: string,
  provider: AuthProvider,
  providers?: Partial<OAuthProviderRegistry>,
): Promise<ProviderTokenResult> {
  const identity = await identityRepository.findByUserAndProvider(env.DB, userId, provider);

  if (!identity?.accessTokenEncrypted) {
    throw new NotFoundError('Linked provider token not found.');
  }

  if (shouldRefreshToken(identity.tokenExpiresAt)) {
    return refreshProviderToken(env, identity, providers);
  }

  return {
    accessToken: await decrypt(identity.accessTokenEncrypted, env.PROVIDER_TOKEN_ENCRYPTION_KEY),
    scopes: identity.scopes,
    tokenExpiresAt: identity.tokenExpiresAt,
  };
}

function shouldRefreshToken(tokenExpiresAt: string | null): boolean {
  if (tokenExpiresAt == null) {
    return false;
  }

  const expiresAtMs = Date.parse(tokenExpiresAt);
  if (Number.isNaN(expiresAtMs)) {
    return false;
  }

  return expiresAtMs <= Date.now() + PROVIDER_TOKEN_REFRESH_BUFFER_MS;
}

async function refreshProviderToken(
  env: Env,
  identity: identityRepository.Identity,
  providers?: Partial<OAuthProviderRegistry>,
): Promise<ProviderTokenResult> {
  const refreshTokenEncrypted = identity.refreshTokenEncrypted;
  if (refreshTokenEncrypted == null) {
    throw new NotFoundError('Linked provider token not found.');
  }

  const oauthProvider = resolveOAuthProviders(providers)[identity.provider as AuthProvider];
  if (oauthProvider.refreshTokens == null) {
    throw new NotFoundError('Linked provider token not found.');
  }

  const refreshToken = await decrypt(
    refreshTokenEncrypted,
    env.PROVIDER_TOKEN_ENCRYPTION_KEY,
  );
  const refreshedTokens = await oauthProvider.refreshTokens(env, {
    refreshToken,
    scopes: identity.scopes,
  });

  if (refreshedTokens.accessToken == null) {
    throw new NotFoundError('Linked provider token not found.');
  }

  const updatedIdentity = await identityRepository.update(env.DB, identity.id, {
    scopes: refreshedTokens.scopes.length > 0 ? refreshedTokens.scopes : identity.scopes,
    accessTokenEncrypted: await encrypt(
      refreshedTokens.accessToken,
      env.PROVIDER_TOKEN_ENCRYPTION_KEY,
    ),
    refreshTokenEncrypted:
      refreshedTokens.refreshToken == null
        ? identity.refreshTokenEncrypted
        : await encrypt(
            refreshedTokens.refreshToken,
            env.PROVIDER_TOKEN_ENCRYPTION_KEY,
          ),
    tokenExpiresAt: refreshedTokens.expiresAt,
  });

  if (updatedIdentity == null || updatedIdentity.accessTokenEncrypted == null) {
    throw new NotFoundError('Linked provider token not found.');
  }

  return {
    accessToken: await decrypt(
      updatedIdentity.accessTokenEncrypted,
      env.PROVIDER_TOKEN_ENCRYPTION_KEY,
    ),
    scopes: updatedIdentity.scopes,
    tokenExpiresAt: updatedIdentity.tokenExpiresAt,
  };
}

export async function linkIdentity(
  env: Env,
  input: LinkIdentityInput,
  providers?: Partial<OAuthProviderRegistry>,
): Promise<{ authorizeUrl: string }> {
  const authorizeUrl = await authService.generateAuthorizeUrl(
    env,
    {
      provider: input.provider,
      callbackBaseUrl: input.callbackBaseUrl,
      flow: 'link',
      purpose: input.purpose ?? 'signin',
      userId: input.userId,
    },
    providers,
  );

  return { authorizeUrl };
}

export async function unlinkIdentity(env: Env, userId: string, identityId: string): Promise<void> {
  const identity = await identityRepository.findById(env.DB, identityId);

  if (!identity || identity.userId !== userId) {
    throw new NotFoundError('Linked identity not found.');
  }

  const totalIdentities = await identityRepository.countByUser(env.DB, userId);

  if (totalIdentities <= 1) {
    throw new ConflictError('Cannot remove the last sign-in identity.');
  }

  await identityRepository.deleteById(env.DB, identityId);
  await auditRepository.create(env.DB, {
    actorType: 'user',
    actorId: userId,
    action: 'identity_unlinked',
    targetType: 'user_identity',
    targetId: identityId,
    details: {
      provider: identity.provider,
    },
  });
}