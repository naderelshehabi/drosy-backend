import { z } from 'zod';

export const authProviderSchema = z.enum(['google', 'microsoft', 'apple']);
export const authPurposeSchema = z.enum(['signin', 'cloud_access']);

const deviceMetaShape = {
  installationId: z.string().min(1),
  deviceName: z.string().min(1),
  platform: z.string().min(1),
  appVersion: z.string().min(1),
  locale: z.string().min(1).optional(),
};

export const exchangeSchema = z.object({
  code: z.string().min(1),
  testUserId: z.string().min(1).optional(),
  ...deviceMetaShape,
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(1),
  ...deviceMetaShape,
});

export const authorizeQuerySchema = z.object({
  purpose: authPurposeSchema.optional(),
});

export const callbackQuerySchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
});

export const linkIdentitySchema = z.object({
  purpose: authPurposeSchema.optional(),
});

export type ExchangeInput = z.infer<typeof exchangeSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type AuthProvider = z.infer<typeof authProviderSchema>;
export type AuthPurpose = z.infer<typeof authPurposeSchema>;
export type AuthorizeQuery = z.infer<typeof authorizeQuerySchema>;
export type CallbackQuery = z.infer<typeof callbackQuerySchema>;
export type LinkIdentityInput = z.infer<typeof linkIdentitySchema>;