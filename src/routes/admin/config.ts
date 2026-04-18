import { Hono } from 'hono';

import type { AppBindings } from '../../env';
import { NotFoundError } from '../../middleware/errors';
import { validateJson, validateQuery } from '../../middleware/validation';
import {
  configHistoryQuerySchema,
  createConfigDraftSchema,
  publishConfigSchema,
  type ConfigHistoryQuery,
  type CreateConfigDraftInput,
  type PublishConfigInput,
} from '../../schemas/config';
import { findById, listHistory } from '../../repositories/config-repository';
import { createDraft, publish, rollback } from '../../services/config-service';

const adminConfigRoutes = new Hono<AppBindings>();

adminConfigRoutes.post('/', validateJson(createConfigDraftSchema), async (c) => {
  const input = c.get('validatedJson') as CreateConfigDraftInput;
  const document = await createDraft(c.env, input);

  return c.json({ document }, 201);
});

adminConfigRoutes.post('/:id/publish', validateJson(publishConfigSchema), async (c) => {
  const input = c.get('validatedJson') as PublishConfigInput;
  const document = await publish(c.env, c.req.param('id'), c.get('userId') ?? 'unknown', input);

  return c.json({ document }, 200);
});

adminConfigRoutes.post('/:id/rollback', async (c) => {
  const document = await rollback(c.env, c.req.param('id'), c.get('userId') ?? 'unknown');

  return c.json({ document }, 200);
});

adminConfigRoutes.get('/history', validateQuery(configHistoryQuerySchema), async (c) => {
  const query = c.get('validatedQuery') as ConfigHistoryQuery;
  const items = await listHistory(c.env.DB, query);

  return c.json(
    {
      items,
      limit: query.limit,
      offset: query.offset,
    },
    200,
  );
});

adminConfigRoutes.get('/:id', async (c) => {
  const document = await findById(c.env.DB, c.req.param('id'));

  if (!document) {
    throw new NotFoundError('Config document not found.');
  }

  return c.json({ document }, 200);
});

export default adminConfigRoutes;