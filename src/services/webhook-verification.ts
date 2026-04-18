import type { Env } from '../env';
import type { SubscriptionSource } from '../schemas/subscription';

export type WebhookVerificationResult =
  | { ok: true }
  | { ok: false; status: 401 | 501; error: string; message: string };

const REVENUECAT_AUTH_HEADER = 'X-RevenueCat-Webhook-Auth-Token';

export function verifyRevenueCatWebhook(request: Request, secret?: string): WebhookVerificationResult {
  const provided = request.headers.get(REVENUECAT_AUTH_HEADER);

  if (!secret || !provided || provided !== secret) {
    return {
      ok: false,
      status: 401,
      error: 'unauthorized',
      message: 'Invalid RevenueCat webhook signature.',
    };
  }

  return { ok: true };
}

export async function verifyAppleWebhook(_request: Request): Promise<WebhookVerificationResult> {
  return {
    ok: false,
    status: 501,
    error: 'not_implemented',
    message: 'Apple subscription webhook verification is not implemented in Phase 4.',
  };
}

export async function verifyGooglePlayWebhook(_request: Request): Promise<WebhookVerificationResult> {
  return {
    ok: false,
    status: 501,
    error: 'not_implemented',
    message: 'Google subscription webhook verification is not implemented in Phase 4.',
  };
}

export async function verifySubscriptionWebhook(
  request: Request,
  source: SubscriptionSource,
  env: Env,
): Promise<WebhookVerificationResult> {
  switch (source) {
    case 'revenuecat':
      return verifyRevenueCatWebhook(request, env.REVENUECAT_WEBHOOK_SECRET);
    case 'apple':
      return verifyAppleWebhook(request);
    case 'google':
      return verifyGooglePlayWebhook(request);
  }
}