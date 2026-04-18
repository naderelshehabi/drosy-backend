import { Hono } from 'hono';

import type { AppBindings } from '../env';
import { NotFoundError } from '../middleware/errors';
import { validateQuery } from '../middleware/validation';
import { configQuerySchema, type ConfigQuery } from '../schemas/config';
import { matchesEtag } from '../services/config-resolution';
import { resolve } from '../services/config-service';

const configRoutes = new Hono<AppBindings>();

configRoutes.get('/config', validateQuery(configQuerySchema), async (c) => {
  const query = c.get('validatedQuery') as ConfigQuery;
  const resolved = await resolve(c.env, query);

  if (!resolved) {
    throw new NotFoundError('No published config exists for the requested selector.');
  }

  if (matchesEtag(c.req.header('If-None-Match'), resolved.etag)) {
    return new Response(null, {
      status: 304,
      headers: new Headers(resolved.headers),
    });
  }

  const headers = new Headers(resolved.headers);
  headers.set('Content-Type', 'application/json; charset=utf-8');

  return new Response(JSON.stringify(resolved.payload), {
    status: 200,
    headers,
  });
});

export default configRoutes;