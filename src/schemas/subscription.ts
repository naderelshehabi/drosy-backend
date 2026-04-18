import { z } from 'zod';

export const subscriptionStatusEnum = z.enum([
  'inactive',
  'trialing',
  'active',
  'grace_period',
  'on_hold',
  'paused',
  'canceled',
  'expired',
]);

export const subscriptionSourceEnum = z.enum(['revenuecat', 'apple', 'google']);

export const revenueCatWebhookEventSchema = z
  .object({
    id: z.string().min(1).optional(),
    type: z.string().min(1).optional(),
    app_user_id: z.string().min(1).optional(),
    original_app_user_id: z.string().min(1).optional(),
    aliases: z.array(z.string().min(1)).optional(),
    original_transaction_id: z.string().min(1).optional(),
    transaction_id: z.string().min(1).optional(),
    subscription_id: z.string().min(1).optional(),
    source_subscription_id: z.string().min(1).optional(),
    source_customer_id: z.string().min(1).optional(),
    product_id: z.string().min(1).optional(),
    entitlement_ids: z.array(z.string().min(1)).optional(),
    plan_code: z.string().min(1).optional(),
    status: z.string().min(1).optional(),
    period_type: z.string().min(1).optional(),
    purchased_at_ms: z.union([z.number(), z.string()]).optional(),
    purchased_at: z.string().min(1).optional(),
    event_timestamp_ms: z.union([z.number(), z.string()]).optional(),
    effective_at_ms: z.union([z.number(), z.string()]).optional(),
    effective_at: z.string().min(1).optional(),
    expiration_at_ms: z.union([z.number(), z.string()]).optional(),
    expiration_at: z.string().min(1).optional(),
    trial_end_ms: z.union([z.number(), z.string()]).optional(),
    trial_end: z.string().min(1).optional(),
    cancel_at_period_end: z.boolean().optional(),
    environment: z.string().min(1).optional(),
  })
  .catchall(z.unknown());

export const webhookPayloadSchema = z
  .object({
    event_type: z.string().min(1).optional(),
    event: revenueCatWebhookEventSchema.optional(),
  })
  .catchall(z.unknown())
  .superRefine((value, ctx) => {
    const type = typeof value.event_type === 'string' ? value.event_type : value.event?.type;

    if (!type) {
      ctx.addIssue({
        code: 'custom',
        message: 'Webhook payload must include event_type or event.type.',
      });
    }
  });

export const planResponseSchema = z.object({
  id: z.string().min(1),
  code: z.string().min(1),
  displayName: z.string().min(1),
  limits: z.record(z.string(), z.unknown()),
  sortOrder: z.number().int().nonnegative(),
});

export const subscriptionSummarySchema = z.object({
  userId: z.string().min(1),
  plan: planResponseSchema.pick({ id: true, code: true, displayName: true, limits: true }),
  status: subscriptionStatusEnum,
  renewal: z.object({
    currentPeriodStart: z.string().nullable(),
    currentPeriodEnd: z.string().nullable(),
    cancelAtPeriodEnd: z.boolean(),
    trialEnd: z.string().nullable(),
  }),
  source: z.object({
    provider: subscriptionSourceEnum,
    environment: z.string().min(1),
    sourceSubscriptionId: z.string().min(1),
    sourceCustomerId: z.string().nullable(),
  }),
  lastEventAt: z.string().nullable(),
});

export const subscriptionWebhookQueueMessageSchema = z.object({
  source: subscriptionSourceEnum,
  payload: webhookPayloadSchema,
});

export type SubscriptionStatus = z.infer<typeof subscriptionStatusEnum>;
export type SubscriptionSource = z.infer<typeof subscriptionSourceEnum>;
export type RevenueCatWebhookEvent = z.infer<typeof revenueCatWebhookEventSchema>;
export type SubscriptionWebhookPayload = z.infer<typeof webhookPayloadSchema>;
export type PlanResponse = z.infer<typeof planResponseSchema>;
export type SubscriptionSummary = z.infer<typeof subscriptionSummarySchema>;
export type SubscriptionWebhookQueueMessage = z.infer<typeof subscriptionWebhookQueueMessageSchema>;