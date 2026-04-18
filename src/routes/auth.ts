import { Hono } from 'hono';
import type { Context } from 'hono';

import type { AppBindings } from '../env';
import { requireAuth } from '../middleware/auth';
import { ValidationError } from '../middleware/errors';
import { validateJson, validateQuery } from '../middleware/validation';
import * as userRepository from '../repositories/user-repository';
import {
  authProviderSchema,
  authorizeQuerySchema,
  callbackQuerySchema,
  exchangeSchema,
  refreshSchema,
  type AuthProvider,
  type AuthorizeQuery,
  type CallbackQuery,
  type ExchangeInput,
  type RefreshInput,
} from '../schemas/auth';
import * as authService from '../services/auth-service';
import type { OAuthProviderRegistry } from '../services/providers';
import * as sessionService from '../services/session-service';

interface CreateAuthRoutesOptions {
  oauthProviders?: Partial<OAuthProviderRegistry>;
}

function getCallbackBaseUrl(c: Context<AppBindings>): string {
  return c.env.AUTH_CALLBACK_BASE_URL || new URL(c.req.url).origin;
}

function parseProvider(providerParam: string): AuthProvider {
  const result = authProviderSchema.safeParse(providerParam);

  if (!result.success) {
    throw new ValidationError('Unsupported auth provider.');
  }

  return result.data;
}

export function createAuthRoutes(options: CreateAuthRoutesOptions = {}) {
  const authRoutes = new Hono<AppBindings>();

  authRoutes.get('/providers', (c) => {
    return c.json(
      {
        providers: ['google', 'microsoft', 'apple'],
      },
      200,
    );
  });

  authRoutes.get('/authorize/:provider', validateQuery(authorizeQuerySchema), async (c) => {
    const provider = parseProvider(c.req.param('provider'));
    const query = c.get('validatedQuery') as AuthorizeQuery;
    const authorizeUrl = await authService.generateAuthorizeUrl(
      c.env,
      {
        provider,
        callbackBaseUrl: getCallbackBaseUrl(c),
        purpose: query.purpose ?? 'signin',
      },
      options.oauthProviders,
    );

    return c.redirect(authorizeUrl, 302);
  });

  authRoutes.get('/callback/:provider', validateQuery(callbackQuerySchema), async (c) => {
    const provider = parseProvider(c.req.param('provider'));
    const query = c.get('validatedQuery') as CallbackQuery;
    const result = await authService.validateCallback(
      c.env,
      {
        provider,
        code: query.code,
        state: query.state,
        callbackBaseUrl: getCallbackBaseUrl(c),
      },
      options.oauthProviders,
    );

    return c.redirect(result.redirectUrl, 302);
  });

  authRoutes.post('/exchange', validateJson(exchangeSchema), async (c) => {
    const input = c.get('validatedJson') as ExchangeInput;

    if (c.env.ENVIRONMENT !== 'production' && input.testUserId) {
      const existingUser = await userRepository.findById(c.env.DB, input.testUserId);

      if (!existingUser) {
        await userRepository.create(c.env.DB, {
          id: input.testUserId,
        });
      }

      const tokens = await sessionService.issueSession(c.env, {
        userId: input.testUserId,
        deviceMeta: {
          installationId: input.installationId,
          deviceName: input.deviceName,
          platform: input.platform,
          appVersion: input.appVersion,
          locale: input.locale ?? null,
        },
      });

      return c.json(tokens, 200);
    }

    const tokens = await authService.exchangeCode(c.env, {
      code: input.code,
      deviceMeta: {
        installationId: input.installationId,
        deviceName: input.deviceName,
        platform: input.platform,
        appVersion: input.appVersion,
        locale: input.locale ?? null,
      },
    });

    return c.json(tokens, 200);
  });

  authRoutes.post('/refresh', validateJson(refreshSchema), async (c) => {
    const input = c.get('validatedJson') as RefreshInput;
    const tokens = await sessionService.refreshSession(c.env, {
      refreshToken: input.refreshToken,
      deviceMeta: {
        installationId: input.installationId,
        deviceName: input.deviceName,
        platform: input.platform,
        appVersion: input.appVersion,
        locale: input.locale ?? null,
      },
    });

    return c.json(tokens, 200);
  });

  authRoutes.post('/logout', requireAuth, async (c) => {
    const sessionId = c.get('sessionId');

    if (!sessionId) {
      return c.json(
        {
          error: 'unauthorized',
          message: 'Authentication is required.',
          requestId: c.get('requestId') ?? 'unknown',
        },
        401,
      );
    }

    await sessionService.revokeSession(c.env, sessionId);
    return c.body(null, 204);
  });

  return authRoutes;
}

const authRoutes = createAuthRoutes();

export default authRoutes;