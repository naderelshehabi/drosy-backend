import { Hono } from 'hono';

import type { AppBindings } from '../env';
import { ValidationError } from '../middleware/errors';
import {
  subscriptionSourceEnum,
  webhookPayloadSchema,
  type SubscriptionSource,
  type SubscriptionWebhookPayload,
} from '../schemas/subscription';
import { verifySubscriptionWebhook } from '../services/webhook-verification';

const webhooksRoutes = new Hono<AppBindings>();

webhooksRoutes.post('/subscriptions/:source', async (c) => {
  const sourceResult = subscriptionSourceEnum.safeParse(c.req.param('source'));

  if (!sourceResult.success) {
    throw new ValidationError('Unsupported subscription webhook source.');
  }

  const source = sourceResult.data as SubscriptionSource;
  const verification = await verifySubscriptionWebhook(c.req.raw, source, c.env);

  if (!verification.ok) {
    return c.json(
      {
        error: verification.error,
        message: verification.message,
        requestId: c.get('requestId') ?? 'unknown',
      },
      verification.status,
    );
  }

  let payload: unknown;

  try {
    payload = await c.req.json();
  } catch {
    throw new ValidationError('Request body must be valid JSON.');
  }

  const parsedPayload = webhookPayloadSchema.safeParse(payload);

  if (!parsedPayload.success) {
    throw new ValidationError('Request validation failed.', parsedPayload.error.flatten());
  }

  await c.env.WEBHOOK_QUEUE.send({
    source,
    payload: parsedPayload.data as SubscriptionWebhookPayload,
  });

  return c.json({ accepted: true }, 200);
});

export default webhooksRoutes;