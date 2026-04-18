import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';

import type { AppBindings } from '../env';
import { requireAuth } from '../middleware/auth';
import { NotFoundError, ValidationError } from '../middleware/errors';
import { validateJson } from '../middleware/validation';
import { authProviderSchema, linkIdentitySchema, type AuthProvider, type LinkIdentityInput } from '../schemas/auth';
import * as accountService from '../services/account-service';
import * as identityService from '../services/identity-service';
import * as subscriptionService from '../services/subscription-service';
import type { OAuthProviderRegistry } from '../services/providers';

const updateProfileSchema = z.object({
  displayName: z.string().min(1).optional(),
  avatarUrl: z.string().url().optional(),
});

type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

interface CreateMeRoutesOptions {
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

export function createMeRoutes(options: CreateMeRoutesOptions = {}) {
  const meRoutes = new Hono<AppBindings>();

  meRoutes.use('*', requireAuth);

  meRoutes.get('/identities', async (c) => {
    const identities = await identityService.listIdentities(c.env, c.get('userId')!);
    return c.json({ identities }, 200);
  });

  meRoutes.get('/provider-tokens/:provider', async (c) => {
    const provider = parseProvider(c.req.param('provider'));
    const token = await identityService.getProviderToken(
      c.env,
      c.get('userId')!,
      provider,
      options.oauthProviders,
    );
    return c.json(token, 200);
  });

  meRoutes.post('/identities/:provider/link', validateJson(linkIdentitySchema), async (c) => {
    const provider = parseProvider(c.req.param('provider'));
    const body = c.get('validatedJson') as LinkIdentityInput;
    const result = await identityService.linkIdentity(
      c.env,
      {
        userId: c.get('userId')!,
        provider,
        purpose: body.purpose ?? 'signin',
        callbackBaseUrl: getCallbackBaseUrl(c),
      },
      options.oauthProviders,
    );

    return c.json(result, 200);
  });

  meRoutes.delete('/identities/:identityId', async (c) => {
    await identityService.unlinkIdentity(c.env, c.get('userId')!, c.req.param('identityId'));
    return c.body(null, 204);
  });

  meRoutes.get('/', async (c) => {
    const profile = await accountService.getProfile(c.env, c.get('userId')!);
    return c.json({ profile }, 200);
  });

  meRoutes.get('/subscription', async (c) => {
    const subscription = await subscriptionService.getSubscription(c.env, c.get('userId')!);

    if (!subscription) {
      throw new NotFoundError('Subscription not found.');
    }

    return c.json({ subscription }, 200);
  });

  meRoutes.patch('/', validateJson(updateProfileSchema), async (c) => {
    const profile = await accountService.updateProfile(
      c.env,
      c.get('userId')!,
      c.get('validatedJson') as UpdateProfileInput,
    );

    return c.json({ profile }, 200);
  });

  meRoutes.delete('/', async (c) => {
    await accountService.deleteAccount(c.env, c.get('userId')!);
    return c.body(null, 204);
  });

  return meRoutes;
}

const meRoutes = createMeRoutes();

export default meRoutes;