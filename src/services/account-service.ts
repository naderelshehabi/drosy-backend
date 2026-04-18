import { NotFoundError } from '../middleware/errors';
import type { Env } from '../env';
import * as auditRepository from '../repositories/audit-repository';
import * as deviceRepository from '../repositories/device-repository';
import * as sessionRepository from '../repositories/session-repository';
import * as subscriptionRepository from '../repositories/subscription-repository';
import * as userRepository from '../repositories/user-repository';

export interface UpdateProfileInput {
  displayName?: string | null;
  avatarUrl?: string | null;
}

export async function getProfile(env: Env, userId: string) {
  const user = await userRepository.findById(env.DB, userId);

  if (!user) {
    throw new NotFoundError('User profile not found.');
  }

  return user;
}

export async function updateProfile(env: Env, userId: string, fields: UpdateProfileInput) {
  const updated = await userRepository.update(env.DB, userId, fields);

  if (!updated) {
    throw new NotFoundError('User profile not found.');
  }

  await auditRepository.create(env.DB, {
    actorType: 'user',
    actorId: userId,
    action: 'profile_updated',
    targetType: 'user',
    targetId: userId,
    details: { ...fields },
  });

  return updated;
}

export async function deleteAccount(env: Env, userId: string): Promise<void> {
  const user = await userRepository.findById(env.DB, userId);

  if (!user) {
    throw new NotFoundError('User profile not found.');
  }

  await sessionRepository.revokeAllForUser(env.DB, userId);

  const activeDevices = await deviceRepository.listActive(env.DB, userId);
  await Promise.all(activeDevices.map((device) => deviceRepository.deactivate(env.DB, device.id)));

  await env.DB.prepare('DELETE FROM user_identities WHERE user_id = ?').bind(userId).run();
  await userRepository.softDelete(env.DB, userId);
  await subscriptionRepository.archiveByUser(env.DB, userId, 'account_deleted');

  await auditRepository.create(env.DB, {
    actorType: 'user',
    actorId: userId,
    action: 'account_deleted',
    targetType: 'user',
    targetId: userId,
  });
}