export const RATE_LIMITS = {
  authExchangePerMinute: 10,
  authAuthorizePerMinute: 5,
  authRefreshPerMinute: 30,
  subscriptionWebhooksPerMinute: 60,
} as const;

export const RATE_LIMITING_STRATEGY =
  'Use Cloudflare Rate Limiting rules for auth and webhook endpoints; keep this module as the code-level reference for the Phase 0 limits.';