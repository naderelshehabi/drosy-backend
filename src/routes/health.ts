import { Hono } from 'hono';

import type { AppBindings } from '../env';

const healthRoutes = new Hono<AppBindings>();

healthRoutes.get('/healthz', async (c) => {
  const timestamp = new Date().toISOString();

  try {
    const result = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();

    if (result?.ok !== 1) {
      throw new Error('Unexpected D1 health check result.');
    }

    return c.json({
      status: 'ok',
      timestamp,
      environment: c.env.ENVIRONMENT,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        requestId: c.get('requestId') ?? 'unknown',
        message: 'D1 health check failed.',
        error: error instanceof Error ? error.message : 'Unknown error',
      }),
    );

    return c.json(
      {
        status: 'degraded',
        timestamp,
        environment: c.env.ENVIRONMENT,
      },
      503,
    );
  }
});

export default healthRoutes;