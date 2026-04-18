import type { MiddlewareHandler } from 'hono';

import type { AppBindings } from '../env';

export function requestLogger(): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const requestId = crypto.randomUUID();
    const startedAt = Date.now();

    c.set('requestId', requestId);

    try {
      await next();
    } finally {
      c.header('X-Request-Id', requestId);

      console.info(
        JSON.stringify({
          requestId,
          method: c.req.method,
          path: new URL(c.req.url).pathname,
          status: c.res.status,
          durationMs: Date.now() - startedAt,
          userId: c.get('userId') ?? null,
        }),
      );
    }
  };
}