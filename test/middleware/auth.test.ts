import { Hono } from 'hono';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';

import type { AppBindings, Env, SupabaseAdminClaims } from '../../src/env';
import { createRequireAdminSupabase, requireAuth } from '../../src/middleware/auth';
import { corsPolicy } from '../../src/middleware/cors';
import { handleError } from '../../src/middleware/errors';
import { requestLogger } from '../../src/middleware/logging';

import { issueSessionForUser, seedUser } from '../helpers/auth-fixtures';
import { getTestEnv, resetPhase2State } from '../helpers/test-env';

function buildEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    CONFIG_KV: {} as KVNamespace,
    WEBHOOK_QUEUE: {} as Queue<unknown>,
    TOKEN_SIGNING_WRAPPING_KEY: 'test-wrapping-key',
    PROVIDER_TOKEN_ENCRYPTION_KEY: 'test-provider-key',
    ENVIRONMENT: 'test',
    AUTH_CALLBACK_BASE_URL: 'https://example.com',
    APP_AUTH_DEEP_LINK_BASE: 'academy.nile.drosy://auth/callback',
    SUPABASE_PROJECT_URL: 'https://example.supabase.co',
    SUPABASE_JWT_AUDIENCE: 'authenticated',
    GOOGLE_CLIENT_ID: 'google-client-id',
    GOOGLE_CLIENT_SECRET: 'google-client-secret',
    MICROSOFT_CLIENT_ID: 'microsoft-client-id',
    MICROSOFT_CLIENT_SECRET: 'microsoft-client-secret',
    APPLE_CLIENT_ID: 'apple-client-id',
    APPLE_TEAM_ID: 'apple-team-id',
    APPLE_KEY_ID: 'apple-key-id',
    APPLE_PRIVATE_KEY: 'test-apple-private-key',
    ...overrides,
  };
}

function createTestApp(
  verifyToken: (token: string, env: Env) => Promise<SupabaseAdminClaims>,
) {
  const app = new Hono<AppBindings>();

  app.use('*', requestLogger());
  app.use('*', corsPolicy());
  app.onError(handleError);
  app.use('/v1/admin/*', createRequireAdminSupabase({ verifyToken }));
  app.get('/v1/admin/healthz', (c) => c.json({ status: 'ok', userId: c.get('userId') ?? null }));

  return app;
}

async function callAdminHealthz(app: Hono<AppBindings>, authorization?: string) {
  const headers = new Headers();

  if (authorization) {
    headers.set('Authorization', authorization);
  }

  const ctx = createExecutionContext();
  const response = await app.fetch(
    new Request('https://example.com/v1/admin/healthz', { headers }),
    buildEnv(),
    ctx,
  );

  await waitOnExecutionContext(ctx);

  return response;
}

function createAuthenticatedTestApp() {
  const app = new Hono<AppBindings>();

  app.use('*', requestLogger());
  app.use('*', corsPolicy());
  app.onError(handleError);
  app.use('/v1/private/*', requireAuth);
  app.get('/v1/private/healthz', (c) =>
    c.json({
      status: 'ok',
      userId: c.get('userId') ?? null,
      deviceId: c.get('deviceId') ?? null,
      sessionId: c.get('sessionId') ?? null,
    }),
  );

  return app;
}

async function callAuthenticatedHealthz(app: Hono<AppBindings>, authorization?: string) {
  const headers = new Headers();

  if (authorization) {
    headers.set('Authorization', authorization);
  }

  const ctx = createExecutionContext();
  const response = await app.fetch(
    new Request('https://example.com/v1/private/healthz', { headers }),
    getTestEnv(),
    ctx,
  );

  await waitOnExecutionContext(ctx);

  return response;
}

describe('requireAdminSupabase', () => {
  it('rejects missing bearer tokens', async () => {
    const app = createTestApp(async () => ({ sub: 'user_admin', app_metadata: { roles: ['admin'] } }));
    const response = await callAdminHealthz(app);
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(401);
    expect(body.error).toBe('unauthorized');
    expect(response.headers.get('X-Request-Id')).toBeTruthy();
  });

  it('rejects invalid Supabase tokens', async () => {
    const app = createTestApp(async () => {
      throw new Error('invalid token');
    });

    const response = await callAdminHealthz(app, 'Bearer invalid-token');
    const body = (await response.json()) as { error: string; message: string };

    expect(response.status).toBe(401);
    expect(body.error).toBe('unauthorized');
    expect(body.message).toContain('Invalid');
  });

  it('rejects authenticated non-admin users', async () => {
    const app = createTestApp(async () => ({
      sub: 'user_member',
      app_metadata: { roles: ['member'] },
    }));

    const response = await callAdminHealthz(app, 'Bearer member-token');
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(403);
    expect(body.error).toBe('forbidden');
  });

  it('accepts valid Supabase admin tokens', async () => {
    const app = createTestApp(async () => ({
      sub: 'user_admin',
      app_metadata: { roles: ['admin'] },
    }));

    const response = await callAdminHealthz(app, 'Bearer admin-token');
    const body = (await response.json()) as { status: string; userId: string | null };

    expect(response.status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.userId).toBe('user_admin');
  });
});

describe('requireAuth', () => {
  beforeEach(async () => {
    await resetPhase2State();
  });

  it('rejects missing Drosy bearer tokens', async () => {
    const app = createAuthenticatedTestApp();
    const response = await callAuthenticatedHealthz(app);
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(401);
    expect(body.error).toBe('unauthorized');
  });

  it('rejects invalid Drosy access tokens', async () => {
    const app = createAuthenticatedTestApp();
    const response = await callAuthenticatedHealthz(app, 'Bearer invalid-token');
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(401);
    expect(body.error).toBe('unauthorized');
  });

  it('accepts valid Drosy access tokens', async () => {
    const user = await seedUser();
    const session = await issueSessionForUser(user.id);
    const app = createAuthenticatedTestApp();
    const response = await callAuthenticatedHealthz(app, `Bearer ${session.accessToken}`);
    const body = (await response.json()) as {
      status: string;
      userId: string | null;
      deviceId: string | null;
      sessionId: string | null;
    };

    expect(response.status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.userId).toBe(user.id);
    expect(body.deviceId).toMatch(/^dev_/);
    expect(body.sessionId).toMatch(/^ses_/);
  });
});