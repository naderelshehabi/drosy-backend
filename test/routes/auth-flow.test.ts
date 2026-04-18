import { createApp } from '../../src/index';
import type { OAuthProvider } from '../../src/services/providers/types';

import { authHeaders, buildDeviceMeta, callApp, ensureSigningKey } from '../helpers/auth-fixtures';
import { resetPhase2State } from '../helpers/test-env';

function createStubProvider(overrides: Partial<OAuthProvider> = {}): OAuthProvider {
  return {
    name: 'google',
    identityScopes: ['openid', 'email', 'profile'],
    cloudAccessScopes: ['drive.readonly'],
    buildAuthorizeUrl(_env, input) {
      const url = new URL('https://provider.example/authorize');
      url.searchParams.set('state', input.state);
      return url.toString();
    },
    async exchangeCode() {
      return {
        accessToken: 'provider-access-token',
        refreshToken: 'provider-refresh-token',
        idToken: null,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scopes: ['openid', 'email', 'profile'],
      };
    },
    async fetchProfile() {
      return {
        subject: 'route-google-subject',
        email: 'route-user@example.com',
        displayName: 'Route User',
        avatarUrl: null,
      };
    },
    ...overrides,
  };
}

describe('auth flow routes', () => {
  beforeEach(async () => {
    await resetPhase2State();
    await ensureSigningKey();
  });

  it('completes authorize -> callback -> exchange -> me with mocked provider flow', async () => {
    const app = createApp({ oauthProviders: { google: createStubProvider() } });
    const authorizeResponse = await callApp('https://example.com/v1/auth/authorize/google', undefined, app);
    const authorizeLocation = authorizeResponse.headers.get('Location');
    const state = authorizeLocation ? new URL(authorizeLocation).searchParams.get('state') : null;

    expect(authorizeResponse.status).toBe(302);
    expect(state).toBeTruthy();

    const callbackResponse = await callApp(
      `https://example.com/v1/auth/callback/google?code=provider-code&state=${state}`,
      undefined,
      app,
    );
    const callbackLocation = callbackResponse.headers.get('Location');
    const exchangeCode = callbackLocation ? new URL(callbackLocation).searchParams.get('code') : null;

    expect(callbackResponse.status).toBe(302);
    expect(callbackLocation).toContain('academy.nile.drosy://auth/callback');
    expect(exchangeCode).toBeTruthy();

    const exchangeResponse = await callApp(
      'https://example.com/v1/auth/exchange',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code: exchangeCode,
          ...buildDeviceMeta({ installationId: 'installation-oauth-flow' }),
        }),
      },
      app,
    );
    const exchangeBody = (await exchangeResponse.json()) as { accessToken: string };

    expect(exchangeResponse.status).toBe(200);
    expect(exchangeBody.accessToken).toBeTruthy();

    const meResponse = await callApp(
      'https://example.com/v1/me',
      {
        headers: authHeaders(exchangeBody.accessToken),
      },
      app,
    );
    const meBody = (await meResponse.json()) as { profile: { email: string } };

    expect(meResponse.status).toBe(200);
    expect(meBody.profile.email).toBe('route-user@example.com');
  });

  it('rejects callback with an invalid state', async () => {
    const response = await callApp(
      'https://example.com/v1/auth/callback/google?code=provider-code&state=invalid-state',
      undefined,
      createApp({ oauthProviders: { google: createStubProvider() } }),
    );
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(403);
    expect(body.error).toBe('invalid_oauth_state');
  });

  it('rejects a duplicate callback that reuses the same state', async () => {
    const app = createApp({ oauthProviders: { google: createStubProvider() } });
    const authorizeResponse = await callApp('https://example.com/v1/auth/authorize/google', undefined, app);
    const authorizeLocation = authorizeResponse.headers.get('Location');
    const state = authorizeLocation ? new URL(authorizeLocation).searchParams.get('state') : null;

    const first = await callApp(
      `https://example.com/v1/auth/callback/google?code=provider-code&state=${state}`,
      undefined,
      app,
    );
    const second = await callApp(
      `https://example.com/v1/auth/callback/google?code=provider-code&state=${state}`,
      undefined,
      app,
    );

    expect(first.status).toBe(302);
    expect(second.status).toBe(403);
  });
});