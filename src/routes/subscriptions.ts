import { Hono } from 'hono';

import type { AppBindings } from '../env';
import * as subscriptionService from '../services/subscription-service';

const subscriptionsRoutes = new Hono<AppBindings>();

subscriptionsRoutes.get('/plans', async (c) => {
  const plans = await subscriptionService.listPlans(c.env);
  return c.json({ plans }, 200);
});
export default subscriptionsRoutes;