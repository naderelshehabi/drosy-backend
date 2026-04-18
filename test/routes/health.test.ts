import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';

import worker from '../../src/index';

import { getTestEnv } from '../helpers/test-env';

describe('GET /healthz', () => {
  it('returns ok when D1 is reachable', async () => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request('https://example.com/healthz'), getTestEnv(), ctx);

    await waitOnExecutionContext(ctx);

    expect(response.status).toBe(200);
    expect(response.headers.get('X-Request-Id')).toBeTruthy();

    const body = (await response.json()) as {
      status: string;
      timestamp: string;
      environment: string;
    };

    expect(body.status).toBe('ok');
    expect(body.timestamp).toMatch(/T/);
    expect(body.environment).toBe(getTestEnv().ENVIRONMENT);
  });
});