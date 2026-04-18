import type { AuthProvider } from '../../schemas/auth';

import { appleProvider } from './apple';
import { googleProvider } from './google';
import { microsoftProvider } from './microsoft';
import type { OAuthProvider } from './types';

export type OAuthProviderRegistry = Record<AuthProvider, OAuthProvider>;

export const defaultOAuthProviders: OAuthProviderRegistry = {
  apple: appleProvider,
  google: googleProvider,
  microsoft: microsoftProvider,
};

export function resolveOAuthProviders(
  overrides?: Partial<OAuthProviderRegistry>,
): OAuthProviderRegistry {
  return {
    ...defaultOAuthProviders,
    ...overrides,
  };
}