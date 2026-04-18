import { Hono } from 'hono';

import type { AppBindings } from '../env';
import { requireAuth } from '../middleware/auth';
import { NotFoundError } from '../middleware/errors';
import * as auditRepository from '../repositories/audit-repository';
import * as deviceRepository from '../repositories/device-repository';
import * as sessionRepository from '../repositories/session-repository';

const devicesRoutes = new Hono<AppBindings>();

devicesRoutes.use('*', requireAuth);

devicesRoutes.get('/', async (c) => {
  const devices = await deviceRepository.listActive(c.env.DB, c.get('userId')!);
  return c.json({ devices }, 200);
});

devicesRoutes.delete('/:deviceId', async (c) => {
  const device = await deviceRepository.findById(c.env.DB, c.req.param('deviceId'));

  if (!device || device.userId !== c.get('userId')) {
    throw new NotFoundError('Device not found.');
  }

  await deviceRepository.deactivate(c.env.DB, device.id);
  await sessionRepository.revokeAllForDevice(c.env.DB, device.id);
  await auditRepository.create(c.env.DB, {
    actorType: 'user',
    actorId: c.get('userId')!,
    action: 'device_deauthorized',
    targetType: 'device',
    targetId: device.id,
    details: {
      installationId: device.installationId,
      platform: device.platform,
    },
  });

  return c.body(null, 204);
});

export default devicesRoutes;