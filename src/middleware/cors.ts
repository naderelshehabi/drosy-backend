import type { MiddlewareHandler } from 'hono';

import type { AppBindings } from '../env';
import { ForbiddenError } from './errors';

const DEFAULT_ADMIN_ORIGIN = 'https://admin.drosy.app';
const ALLOW_METHODS = 'GET,POST,PATCH,DELETE,OPTIONS';
const ALLOW_HEADERS = 'Authorization,Content-Type';
const MAX_AGE_SECONDS = '86400';

interface CorsOptions {
  adminOrigin?: string;
}

function applyCorsHeaders(c: Parameters<MiddlewareHandler<AppBindings>>[0], origin: string) {
  c.header('Access-Control-Allow-Origin', origin);
  c.header('Access-Control-Allow-Methods', ALLOW_METHODS);
  c.header('Access-Control-Allow-Headers', ALLOW_HEADERS);
  c.header('Access-Control-Max-Age', MAX_AGE_SECONDS);
  c.header('Vary', 'Origin');
}

export function corsPolicy(options: CorsOptions = {}): MiddlewareHandler<AppBindings> {
  const adminOrigin = options.adminOrigin ?? DEFAULT_ADMIN_ORIGIN;

  return async (c, next) => {
    const origin = c.req.header('Origin');

    if (!origin) {
      await next();
      return;
    }

    const pathname = new URL(c.req.url).pathname;
    const isAdminRoute = pathname.startsWith('/v1/admin');

    if (!isAdminRoute || origin !== adminOrigin) {
      throw new ForbiddenError('Browser-origin requests are not allowed for this route.', 'cors_forbidden');
    }

    applyCorsHeaders(c, origin);

    if (c.req.method === 'OPTIONS') {
      return c.body(null, 204);
    }

    await next();
    applyCorsHeaders(c, origin);
  };
}