# Drosy Cloudflare Workers Backend Implementation Plan

Date: 2026-04-17
Last updated: 2026-04-17 (rev 3)

## Goal

Build a Cloudflare Workers backend for Drosy that becomes the single remote entry point for:

1. Central app configuration with immutable versions, safe deployment, and cacheable delivery.
2. User account and session management for two client modes only: guest mode and authenticated mode.
3. Subscription state, plan catalog, and normalized lifecycle data, with premium-access enforcement deferred for now.

The target end state is that the mobile app embeds only the backend base URL. All other runtime configuration comes from the backend.

## Current State

The Flutter app is not starting from zero. It already has direct client-side dependencies that shape the migration plan:

- `lib/main.dart` initializes Supabase directly in the app.
- `lib/core/config/supabase_config.dart` embeds `SUPABASE_URL` and `SUPABASE_ANON_KEY` via `--dart-define`.
- `lib/domain/repositories/auth_repository.dart` is explicitly modeled around Supabase auth and linked social identities.
- `lib/data/repositories/auth_repository_impl.dart` uses `supabase_flutter` for Google, Microsoft, and Apple sign-in.
- `lib/presentation/providers/cloud_account_provider.dart` and `lib/presentation/providers/sync_providers.dart` pull Google Drive and OneDrive provider tokens from the auth layer.
- Guest mode is the default product behavior and must remain intact.

This means the backend effort is both a new backend implementation and a controlled migration away from direct auth/config dependencies embedded in the app.

## Scope

### In Scope

- Public configuration endpoint consumed by the app at startup.
- Backend-owned session model for authenticated users.
- Account profile APIs.
- Linked identity model for Google, Microsoft, and Apple.
- Subscription state and plan APIs.
- Webhook ingestion and reconciliation for subscription state.
- Account deletion flow compliant with Apple and Google store requirements.
- App migration plan so the backend becomes the only embedded remote endpoint.
- Lightweight admin UI for config management, deployed to Cloudflare Pages.

### Out of Scope

- Payment capture, checkout, invoicing, tax, and refunds.
- Full cloud file sync proxying for Google Drive, OneDrive, and Dropbox.
- Premium feature gating and offline entitlement enforcement.
- Offline entitlement tokens.
- Per-user experimentation or non-cacheable config targeting.

### Permanently Out of Scope

- Server-managed anonymous account mode. There is no anonymous server identity. The system has exactly two client modes: guest (local-only, no server interaction) and authenticated (backend-issued session). This is not deferred — it is a design decision.

## Recommended Architecture

Use Cloudflare Workers as the backend-for-frontend and API boundary, with Cloudflare-managed storage for Drosy-owned state.

### Core Components

- Cloudflare Workers: public API, auth callback handling, account APIs, subscription APIs, webhook receivers.
- Cloudflare D1: relational system of record for users, sessions, linked identities, plans, subscriptions, and audit records.
- Cloudflare KV: cache for published config artifacts and subscription-summary hot paths.
- Cloudflare Queues: asynchronous processing for subscription webhooks and background reconciliation jobs.
- Cloudflare Cron Triggers: scheduled reconciliation of subscription state, stale session cleanup, and future guest-restriction housekeeping.
- Cloudflare Secrets: provider secrets, token-signing keys, encryption keys, and upstream service credentials.

### External Systems

- Identity provider: keep Supabase Auth only as a transitional identity backend if migration speed matters, or replace it later. The app should no longer talk to Supabase directly.
- Admin authentication and authorization: use Supabase Auth for the admin UI and admin API endpoints. Admin users are marked in Supabase auth metadata and authorized by the backend from verified Supabase JWT claims.
- Subscription source of truth: use RevenueCat or store-server notifications as the upstream subscription source. Recommendation: use RevenueCat first because Drosy needs subscription-state normalization, not payment orchestration.

## Design Principles

- Only the backend base URL is compiled into the app.
- The backend returns only non-secret configuration.
- The client has two modes only: guest mode and authenticated mode.
- Guest mode remains local-only. It does not create a server-side account or session.
- Guest mode is unrestricted during development. Production guest restrictions are deferred, but the plan must leave room to add them through config and backend enforcement later.
- Backend APIs must support versioned rollout and backward compatibility during app migration.
- Config is published as immutable versioned artifacts.
- `schemaVersion` defines the response contract shape. `configVersion` identifies the published config artifact.
- The cache key for config is derived only from the request URL. The config endpoint must not depend on hidden headers or user-specific server state.
- Feature flags are part of the published config document in v1. There is no separate runtime feature-flag store in the first implementation.
- Device limits are enforced server-side for authenticated users.
- Premium access enforcement is explicitly deferred until subscription state is stable and the client migration is complete.
- The app should stop depending on provider access tokens stored in the auth session as the long-term design.
- Access tokens are JWTs (stateless validation at the edge). Refresh tokens are opaque (always validated server-side via D1).
- Refresh-token and session revocation are immediate. Access-token revocation is eventually consistent and bounded by the access-token TTL. A revoked access token may remain usable for up to 15 minutes, which is acceptable for this system.
- OAuth callback flows must validate a cryptographic `state` parameter to prevent CSRF.
- All API endpoints that accept or return data must declare a CORS policy. Native mobile clients do not need CORS, but the admin UI and any future web client do. Default: reject browser-origin requests on API routes unless the origin matches the admin UI domain.

## Target Backend Responsibilities

### 1. Central Config

The app should fetch a versioned JSON document from the backend before initializing remote-dependent features. The config system should support safe deployment, immutable versions, and an evolving schema model while remaining cacheable.

The config endpoint should cover:

- Minimum supported app version by platform.
- Soft upgrade and hard-block upgrade rules.
- Feature flags for the current published config version.
- Auth provider availability.
- Subscription product catalog metadata for UI presentation.
- Support, legal, and marketing URLs.
- Operational kill switches.
- Backend-driven limits and quotas.
- Guest-mode policy metadata, including future restrictions.

The config endpoint must not return:

- OAuth client secrets.
- Payment secrets.
- Service-role credentials.
- Any secret required to impersonate backend trust.

#### Cacheability and Addressability

The config endpoint is a cacheable endpoint and must support requesting a specific config version.

Recommended contract:

- `GET /v1/config?schemaVersion=1&platform=android&channel=stable` returns the latest active config artifact for that selector.
- `GET /v1/config?schemaVersion=1&platform=android&channel=stable&configVersion=2026.04.17.1` returns that exact immutable artifact.

Rules:

- All response-shaping inputs must be explicit URL query parameters so the result is cacheable by URL.
- No `X-Client-Context` header or hidden request state should affect the payload in v1.
- Latest-version requests are cacheable with `ETag` and shorter TTLs.
- Exact-version requests are immutable and cacheable with long TTLs.
- If the requested config version does not exist for the selector, return `404`.

#### Config Model and Versioning

The plan needs two independent version concepts:

- `schemaVersion`: the response schema understood by the client.
- `configVersion`: the published config artifact version.

Evolution rules:

- Additive, backward-compatible fields stay within the same `schemaVersion`.
- Breaking response-shape changes require a new `schemaVersion`.
- The backend may serve multiple schema versions concurrently during app migration.
- Published config artifacts are immutable after activation. A rollback publishes a previous artifact again as the active version for a selector; it does not mutate history.

#### Config Resolution Model

To keep the endpoint cacheable, v1 config resolution is selector-based, not per-user and not per-installation.

Supported selectors in v1:

- `schemaVersion`
- `platform`
- `channel` such as `stable`, `beta`, or `internal`

Not supported in v1 on the cacheable endpoint:

- App-version-specific or locale-specific artifact selection
- Per-user targeting
- Per-installation percentile rollout
- Hidden header-based config evaluation

If finer-grained experiments are needed later, add a separate experimentation service or pre-publish additional config artifacts for explicit audience selectors instead of making `/v1/config` depend on opaque request context.

#### Config Deployment Safety

Inspired by AWS AppConfig deployment strategies:

- **Schema validation**: every config document must pass JSON Schema validation before it can be published. The JSON Schema for each `schemaVersion` is committed to the repo at `src/schemas/config-v{N}.json` and used by both the backend validation logic and the admin UI.
- **Draft and publish lifecycle**: config is created as `draft`, validated, then promoted to `active`.
- **Channel-based staged rollout**: rollout happens by promoting config versions through explicit channels such as `internal` -> `beta` -> `stable`, rather than by per-installation randomization in v1.
- **Instant rollback**: a prior config artifact can be reactivated for a selector.

#### Config Freshness and Caching

**Server-side (Cloudflare KV)**:

- Active config artifacts are published to KV on every config activation.
- KV key format should include the selector and exact config version, for example `config:{environment}:{schemaVersion}:{platform}:{channel}:{configVersion}`.
- Latest-version alias keys may point to the active version for a selector, for example `config:{environment}:{schemaVersion}:{platform}:{channel}:current`.

**Client-side (Flutter app)**:

- The app ships with a baked-in default config in the asset bundle so it can start on first launch without network.
- On launch, the app fetches `GET /v1/config` using `If-None-Match`.
- If the response is `304 Not Modified`, the cached config is used.
- If the response is `200`, the returned config is cached to device storage and becomes the last-known-good config for that selector.
- Minimum fetch interval is 5 minutes in production.
- Use stale-while-revalidate: start with baked-in or cached config immediately, then refresh in the background.

#### Future Config Work

Not required for launch, but planned follow-up work may include:

- Real-time config invalidation via SSE or WebSocket fan-out.
- Additional audience selectors.
- Production guest-mode restrictions expressed through config and enforced by the app and backend.
- Per-user or per-installation experiment targeting via a separate experimentation endpoint.

### 2. User Accounts

The backend should provide:

- Sign-in initiation and callback handling for Google, Microsoft, and Apple.
- Session issuance and refresh.
- User profile read and update.
- Account deletion compliant with Apple App Store and Google Play requirements.
- Linked identity listing and unlinking.
- Device listing and device-limit enforcement.
- Authenticated access to account and subscription state.

#### Client Modes

The system supports only two client modes:

- **Guest mode**: no backend account and no backend session. During development this remains unrestricted.
- **Authenticated mode**: backend-issued session tied to a user and device.

Planned later work:

- Add production guest restrictions through config and backend-enforced quotas once the authenticated path is stable.
- Keep that work separate from the initial backend rollout so guest mode is not unintentionally broken during migration.

#### Device and Session Lifecycle

This fixes the earlier ambiguity between session issuance and device registration.

Rules:

- Sessions are created only during `POST /v1/auth/exchange` and `POST /v1/auth/refresh`.
- Those endpoints must receive installation and device metadata.
- During session creation or refresh, the backend atomically upserts the device record, checks device limits, and then issues or rotates tokens.
- `GET /v1/me/devices` and `DELETE /v1/me/devices/:deviceId` are management endpoints only. They do not issue sessions.
- If a device is deauthorized, all sessions for that device are revoked.

#### Device Limit Enforcement

Inspired by Keycloak and Auth0 session controls:

- Each plan defines a `maxDevices` limit.
- The `devices` table tracks active devices per authenticated user.
- During auth exchange or refresh, the backend checks the active device count against the plan limit.
- If the limit is exceeded, return `409 Conflict` with the list of active devices so the user can deauthorize one.
- Enforce a maximum of one active session per device by default. A new session on the same device revokes the prior one.

#### Linked Identities

- `POST /v1/me/identities/:provider/link` links an additional Google, Microsoft, or Apple identity to an already authenticated account.
- `DELETE /v1/me/identities/:identityId` removes a linked identity subject to business rules such as not removing the last sign-in method without another recovery path.
- Identity sign-in and base account linking should request the minimum identity scopes required by Google, Microsoft, and Apple.
- Additional Google Drive or OneDrive scopes are requested only when the user explicitly links cloud access or the transitional provider-token flow needs them.

#### Account Deletion

Apple and Google both require apps to support user-initiated account deletion.

- `DELETE /v1/me` initiates account deletion for the authenticated user.
- Account deletion cascades to: revoke all refresh sessions, deactivate all devices, unlink all identities, soft-delete and archive the user record, and archive any active subscription records while retaining store/provider references and historical subscription events for compliance.
- Access tokens issued before deletion may remain valid until their normal expiry window, up to 15 minutes.
- Deletion is soft by default. After a grace period (for example 30 days), non-compliance-critical profile PII may be redacted or purged, but archived account, subscription, and billing-reference records remain retained as required for compliance and store obligations.
- Audit log records the deletion event with the actor and timestamp.
- The grace period and purge policy should be documented in the privacy policy.

### 3. Subscription Management

The backend should provide:

- Normalized plan and subscription records.
- Current subscription state for the authenticated user.
- Webhook ingestion from the chosen subscription provider.
- Reconciliation jobs to correct drift.
- A stable app-facing contract that hides store-specific differences.

Premium access is deferred for now.

That means:

- The backend should normalize and expose subscription state.
- The app may display subscription state and plan information.
- The app should not yet rely on subscription state to gate premium features.
- Offline entitlement tokens are deferred until premium enforcement is actually implemented.

#### Subscription Read Path

- `GET /v1/me/subscription` returns the normalized subscription summary for the authenticated user.
- Subscription-summary caching in KV is allowed as an optimization, but it is not a functional dependency for launch.
- If KV is used, cache entries should be short-lived and invalidated on webhook processing.

#### Webhook Signature Verification

- **RevenueCat**: verify the `X-RevenueCat-Webhook-Auth-Token` header against the configured secret.
- **Apple App Store Server Notifications v2**: verify signed JWS payloads against Apple's trust chain.
- **Google Play RTDN**: verify the Google-signed OIDC token on the push request if Pub/Sub push delivery is used.

All webhook payloads must be stored in `subscription_events` before processing so failed events can be replayed.

## Proposed API Surface

### Public Endpoints

- `GET /v1/config` — cacheable endpoint that supports `schemaVersion`, `platform`, `channel`, and optional `configVersion` query parameters.
- `GET /healthz`

### Auth Endpoints

- `GET /v1/auth/providers`
- `GET /v1/auth/authorize/:provider`
- `GET /v1/auth/callback/:provider`
- `POST /v1/auth/exchange`
- `POST /v1/auth/refresh`
- `POST /v1/auth/logout`

### Account Endpoints

- `GET /v1/me`
- `PATCH /v1/me`
- `DELETE /v1/me` — initiate account deletion with soft-delete and deferred PII purge.
- `GET /v1/me/identities`
- `POST /v1/me/identities/:provider/link`
- `DELETE /v1/me/identities/:identityId`
- `GET /v1/me/devices`
- `DELETE /v1/me/devices/:deviceId`

### Subscription Endpoints

- `GET /v1/me/subscription`
- `GET /v1/plans`
- `POST /v1/webhooks/subscriptions/:source`

### Admin Endpoints (Internal)

- `POST /v1/admin/config` — create a new config draft.
- `POST /v1/admin/config/:id/publish` — activate a draft for a selector.
- `POST /v1/admin/config/:id/rollback` — reactivate a prior config version.
- `GET /v1/admin/config/history` — list config versions.
- `POST /v1/admin/plans` — create or update plans.
- `GET /v1/admin/users/:userId` — admin user lookup.
- `DELETE /v1/admin/users/:userId/sessions` — revoke all sessions for a user.

### Transitional Endpoints

Only if the app migration must preserve current cloud-provider flows while auth is being moved behind the backend:

- `POST /v1/me/provider-token/:provider`

This endpoint exchanges the user's linked identity credentials for a short-lived, scoped provider access token.

Rules:

- Only available for providers the user has a linked identity for (`google`, `microsoft`).
- Returns a short-lived access token (typically 1 hour, set by the provider).
- The backend refreshes the stored provider refresh token if the access token has expired, then returns the new access token.
- Base sign-in should not automatically request cloud file scopes. If the linked identity does not already carry the required cloud scopes, return a structured error indicating that additional provider consent is required.
- Scopes returned must be the minimum required for the operation (e.g., `drive.readonly` for Google Drive, `Files.Read` for OneDrive).
- The response includes `accessToken`, `expiresAt`, and `scopes`.
- If the stored refresh token is invalid or revoked, return `401` with a body indicating the user must re-link the identity.
- This endpoint must not become permanent. It is removed in Phase 6 when cloud-provider integration moves behind backend-owned connections.
- Rate-limit to 10 requests per minute per user per provider.

## Suggested Config Contract

Example response shape for `GET /v1/config?schemaVersion=1&platform=android&channel=stable`:

```json
{
  "schemaVersion": 1,
  "configVersion": "2026.04.17.1",
  "publishedAt": "2026-04-17T12:00:00Z",
  "environment": "production",
  "platform": "android",
  "channel": "stable",
  "minimumSupported": {
    "version": "1.4.0"
  },
  "upgradePolicy": {
    "mode": "soft",
    "targetVersion": "1.4.0"
  },
  "features": {
    "accounts": true,
    "subscriptions": true,
    "cloudGoogle": true,
    "cloudMicrosoft": true,
    "cloudDropbox": true,
    "remoteAnnouncements": false
  },
  "auth": {
    "providers": ["google", "microsoft", "apple"],
    "guestMode": {
      "enabled": true,
      "policy": "unrestricted-development",
      "plannedRestriction": true
    }
  },
  "plans": [
    {
      "code": "free",
      "displayName": "Free",
      "limits": { "cloudAccounts": 0, "maxDevices": 1 }
    },
    {
      "code": "pro",
      "displayName": "Drosy Pro",
      "limits": { "cloudAccounts": 5, "maxDevices": 3 }
    }
  ],
  "urls": {
    "support": "https://drosy.app/support",
    "privacy": "https://drosy.app/privacy",
    "terms": "https://drosy.app/terms"
  },
  "maintenance": {
    "enabled": false,
    "message": null,
    "allowedVersions": []
  }
}
```

### Config Behavior Requirements

- Support `ETag` and `If-None-Match`.
- Support exact artifact retrieval by `configVersion`.
- Cache the last-known-good config on device.
- Ship a baked-in default config in the app asset bundle.
- Keep `schemaVersion` and `configVersion` distinct.
- Allow only URL-based selectors to affect the response.
- Minimum fetch interval: 5 minutes in production.
- Use stale-while-revalidate on the client.
- Require JSON Schema validation before a config document can be promoted to `active`.
- Support a `maintenance` block for app-wide maintenance messaging.

## Suggested Auth Contract

### Mobile Flow

Recommended flow:

1. App boots with only the backend base URL.
2. App fetches `/v1/config` and `/v1/auth/providers`.
3. If the user stays in guest mode, no backend session is created.
4. If the user signs in, the app launches a system browser to `/v1/auth/authorize/:provider`.
5. Worker generates a cryptographic `state` nonce, stores it short-lived in KV (TTL 10 minutes), and redirects to the provider with `state` attached.
6. Provider redirects to `/v1/auth/callback/:provider` with the authorization code and `state`.
7. Worker validates `state` against KV (and deletes it to prevent replay), then exchanges the authorization code with the provider.
8. Worker redirects to the app deep link with a one-time exchange code.
9. App calls `/v1/auth/exchange` with the exchange code, installation ID, and device metadata.
10. Backend upserts the device record, enforces device limits, and returns Drosy access and refresh tokens.
11. App stores the refresh token securely and uses access tokens for API calls.

### Session Model

- **Access token format**: JWT signed with an asymmetric key (Ed25519 or RS256). Contains `sub` (user ID), `did` (device ID), `iat`, `exp`, and `jti`. Validated at the edge without a D1 round-trip.
- **Refresh token format**: opaque random token (256-bit). Stored as a SHA-256 hash in D1. Always validated server-side.
- Access token lifetime: 10 to 15 minutes.
- Refresh token lifetime: 30 to 90 days with rotation.
- Refresh token storage: secure OS keychain or keystore only.
- Revocation: logout revokes the current session; device deauthorization revokes all sessions on that device; account deletion revokes all refresh sessions immediately. Already-issued access tokens may remain valid until expiry, with a maximum delay of 15 minutes.
- Device binding: every session records device and app metadata.

#### Signing Key Hierarchy

Access token signing keys are stored in the `signing_keys` table. The `private_key_encrypted` column is encrypted using a root wrapping key stored as a Cloudflare Secret (`TOKEN_SIGNING_WRAPPING_KEY`). This provides defense-in-depth: a D1 data leak alone does not expose signing keys. Key rotation creates a new active key; previous keys remain for verification until all tokens signed by them have expired.

## Suggested Subscription Model

Recommendation: normalize subscription state in D1 and ingest changes from RevenueCat webhooks first.

Reasoning:

- Drosy needs subscription-state normalization and plan visibility now.
- RevenueCat collapses Apple and Google store complexity into one webhook stream.
- Premium enforcement is deferred, so the immediate need is stable normalized state, not client-side entitlement enforcement.

If RevenueCat is not acceptable, replace it with direct App Store Server Notifications and Google Play RTDN integration, but that adds significant operational complexity.

### Normalized States

Use a small internal enum regardless of source:

- `inactive`
- `trialing`
- `active`
- `grace_period`
- `on_hold`
- `paused`
- `canceled`
- `expired`

Keep support for Google-specific lifecycle states such as `on_hold`, even if the initial app UI does not surface every state distinctly.

### App-Facing Subscription Response

```json
{
  "userId": "usr_123",
  "plan": {
    "code": "pro",
    "displayName": "Drosy Pro"
  },
  "status": "active",
  "renewal": {
    "currentPeriodEnd": "2026-05-17T00:00:00Z",
    "cancelAtPeriodEnd": false
  },
  "source": {
    "provider": "revenuecat",
    "environment": "production"
  }
}
```

## Data Model

Use D1 as the system of record for normalized app-facing state.

### Core Tables

`users`

- `id`
- `email`
- `display_name`
- `avatar_url`
- `created_at`
- `updated_at`
- `deleted_at`
- `archived_at`
- `last_seen_at`

`user_identities`

- `id`
- `user_id`
- `provider`
- `provider_subject`
- `email`
- `scopes_json`
- `access_token_encrypted`
- `refresh_token_encrypted`
- `token_expires_at`
- `created_at`
- `updated_at`
- **Unique constraint**: `(provider, provider_subject)` — prevents duplicate identity linking across users.
- **Index**: `(user_id)` — fast lookup of all identities for a user.

`sessions`

- `id`
- `user_id`
- `device_id`
- `refresh_token_hash` — SHA-256 hash of the opaque refresh token.
- `issued_at`
- `expires_at`
- `last_seen_at`
- `revoked_at`
- `app_version`
- `platform`
- `ip_hash` — SHA-256 of the client IP. Used for abuse detection only; raw IPs are never stored.
- **Index**: `(user_id, device_id)` — enforces one-session-per-device lookup.
- **Index**: `(refresh_token_hash)` — fast token validation on refresh.

`devices`

- `id`
- `user_id`
- `installation_id`
- `device_name`
- `platform`
- `app_version`
- `push_token`
- `locale`
- `is_active`
- `last_seen_at`
- `created_at`
- `deactivated_at`
- **Unique constraint**: `(user_id, installation_id)` — ensures correct upsert behavior during session issuance.
- **Index**: `(user_id, is_active)` — fast device-count check for limit enforcement.

`plans`

- `id`
- `code`
- `display_name`
- `limits_json`
- `is_active`
- `sort_order`
- `created_at`
- `updated_at`

`subscriptions`

- `id`
- `user_id`
- `plan_id`
- `source_provider`
- `source_customer_id`
- `source_subscription_id`
- `status`
- `current_period_start`
- `current_period_end`
- `cancel_at_period_end`
- `trial_end`
- `environment`
- `last_event_at`
- `archived_at`
- `archived_reason`
- `created_at`
- `updated_at`
- **Unique constraint**: `(source_provider, source_subscription_id)` — prevents duplicate subscription records from the same upstream source.
- **Index**: `(user_id)` — fast subscription lookup for authenticated user.

`subscription_events`

- `id`
- `subscription_id`
- `source_provider`
- `source_event_id`
- `event_type`
- `effective_at`
- `payload_json`
- `received_at`
- `processed_at`
- **Unique constraint**: `(source_provider, source_event_id)` — idempotent webhook processing. On conflict, skip or update; never double-process.

`config_documents`

- `id`
- `environment`
- `schema_version`
- `config_version`
- `platform`
- `channel`
- `status` — `draft`, `active`, `archived`
- `payload_json`
- `etag`
- `published_at`
- `published_by`
- `supersedes_config_version`
- `created_at`
- **Unique constraint**: `(environment, schema_version, platform, channel, config_version)` — ensures immutable artifact addressability.

`audit_log`

- `id`
- `actor_type`
- `actor_id`
- `action`
- `target_type`
- `target_id`
- `details_json`
- `created_at`
- **Retention policy**: audit records older than 1 year are archived or purged via Cron Trigger. D1 has storage limits; plan for TTL-based cleanup.
- **Index**: `(target_type, target_id)` — fast lookup of events for a specific entity.

`signing_keys`

- `id`
- `purpose` — `access_token`, `session_jwt`, or similar
- `algorithm`
- `public_key`
- `private_key_encrypted` — encrypted using the root wrapping key from Cloudflare Secrets (`TOKEN_SIGNING_WRAPPING_KEY`).
- `is_active`
- `rotated_at`
- `created_at`

Note on `limits_json` in `plans`: storing limits as JSON means limit values cannot be queried directly in D1. This is acceptable for the current use case where limits are read as a blob and interpreted by the application layer. If per-limit querying becomes necessary, denormalize into columns.

## Implementation Strategy

Use a phased rollout. This keeps the app usable while the backend replaces direct dependencies.

## Phase 0: Backend Foundation

1. Create the Worker project structure.
2. Add D1, KV, Queues, and environment bindings.
3. Add schema migration tooling.
4. Add request validation, auth middleware, logging, and error handling.
5. Add Supabase-backed admin authentication and authorization for admin endpoints from the start.

Verify:

- Worker deploys to dev and prod environments.
- D1 migrations run successfully.
- Health endpoint works.
- Admin endpoints reject requests without a valid Supabase admin session.

## Phase 1: Central Config

1. Define the config JSON Schema for `schemaVersion` 1 and commit to `src/schemas/config-v1.json`.
2. Create `GET /v1/config` with `ETag` support and exact-version retrieval.
3. Add draft, publish, and rollback flow for immutable config artifacts via admin API.
4. Build the admin UI for config management (Astro + React on Cloudflare Pages) using Supabase Auth for sign-in.
5. Update the Flutter app bootstrap to fetch config before remote-dependent initialization.
6. Keep current Supabase auth temporarily if needed during this phase.

Verify:

- App starts with baked-in default config when offline on first launch.
- App starts with cached config when offline on later launches.
- Exact-version config requests return immutable artifacts.
- Minimum-version blocks work correctly.
- Admin can create, validate, publish, and rollback config artifacts via the admin UI.
- Config documents that fail JSON Schema validation cannot be promoted to `active`.

## Phase 2: Account API and Session Model

1. Define Drosy access token (JWT) and refresh token (opaque) formats.
2. Implement `/v1/me`, `PATCH /v1/me`, `DELETE /v1/me`, `/v1/auth/refresh`, `/v1/auth/logout`, and device-aware session issuance.
3. Refactor Flutter auth abstractions so they no longer expose Supabase-specific concepts.
4. Add backend-backed session persistence in the app.
5. Keep Supabase-backed admin auth in place; it remains independent from the Drosy end-user auth migration.

Verify:

- Authenticated API calls succeed with Drosy tokens.
- Token refresh works after app restart.
- Session issuance, device upsert, and device-limit checks happen atomically.
- Logout, device deauthorization, and account deletion immediately revoke refresh sessions, while access-token revocation remains bounded by the 15-minute access-token TTL.
- Guest mode still functions without regressions.

## Phase 3: Provider Sign-In Behind Worker

1. Implement browser-based sign-in initiation on the Worker.
2. Implement callback and one-time code exchange.
3. Implement linked identity list, link, and unlink endpoints.
4. Split identity scopes from cloud-access scopes so Google and Microsoft meet both sign-in requirements and the transitional provider-token use case.
5. Replace direct `supabase_flutter` sign-in flows in the app.
6. Remove embedded Supabase URL and anon key from app runtime config.

Verify:

- Google, Microsoft, and Apple sign-in work end to end.
- Linked identities can be added and removed safely.
- The app build no longer requires Supabase runtime defines.

## Phase 4: Subscription State

1. Implement plans and subscriptions schema.
2. Add webhook receiver and queue consumer.
3. Normalize upstream subscription events into Drosy status values.
4. Add `/v1/me/subscription` and `/v1/plans`.
5. Expose subscription state in the app without using it to gate premium features yet.

Verify:

- Subscription changes appear in the app within an acceptable SLA.
- Trial, renewal, cancel, grace-period, on-hold, and expiry states are represented correctly.
- The app can display normalized subscription state without enforcing premium access.

## Phase 5: Production Guest Restrictions

1. Define guest-mode restrictions for production in config and product policy.
2. Add app-side guest restrictions and server-side enforcement where required.
3. Keep development guest mode unrestricted.

Verify:

- Development builds keep unrestricted guest mode.
- Production builds can enforce the configured guest restrictions.

## Phase 6: Remove Transitional Dependencies

1. Remove direct client use of Supabase auth SDK from Flutter.
2. Remove compile-time auth secrets from app build scripts.
3. Remove any transitional provider-token endpoint once backend-managed integrations are ready.
4. Freeze the public contract and document versioning rules.

Verify:

- The only embedded remote endpoint is the Drosy backend URL.
- App auth behavior works without direct third-party SDK dependency.

## Deferred Work

These are explicitly deferred so they do not muddy the initial implementation:

- Premium feature gating based on subscription state.
- Offline entitlement tokens.
- Per-user experimentation or non-cacheable config targeting.
- Premium access enforcement in the app or backend.

## Admin UI

A lightweight admin interface for config management, deployed as a static site on Cloudflare Pages.

### Architecture

- **Framework**: Astro with React islands for interactive components.
- **Hosting**: Cloudflare Pages, deployed from a `admin/` directory in the `drosy-backend` repo.
- **Auth**: uses Supabase Auth in the browser. The admin UI sends the Supabase access token to the backend admin API, and the backend verifies the token against Supabase JWKS and authorizes only users marked as admins.
- **Scope**: config management only in v1. User and subscription admin views are deferred.

### Features (v1)

- View all config documents with status, selector, and version.
- Create a new config draft with a JSON editor.
- Validate a draft against the JSON Schema for the target `schemaVersion` before publish.
- Publish a draft to a specific channel.
- Rollback: reactivate a previous config artifact for a selector.
- View config history and diff between versions.

### Design Constraints

- The admin UI is a separate Cloudflare Pages deployment, not part of the Worker.
- The admin UI communicates only with the Drosy backend API (`/v1/admin/*` endpoints).
- CORS is configured on the Worker to allow requests from the admin UI origin only.
- The admin UI does not have direct D1 or KV access.
- The admin UI must never embed a long-lived backend admin secret.

## Flutter App Changes Required

Even though this document lives in `drosy-backend`, several app changes are mandatory.

### Bootstrap Changes

- Replace `Supabase.initialize(...)` in `lib/main.dart` with a backend bootstrap client.
- Introduce a `RemoteConfigService` and cached config repository.
- Ship a baked-in default config as a JSON asset in the Flutter asset bundle.
- Initialize optional features only after config is loaded.
- Implement stale-while-revalidate.
- Enforce minimum fetch interval.
- Support requesting a specific config version for debugging and rollback verification.

### Auth Changes

- Replace the current Supabase-specific `AuthRepository` contract with a backend-agnostic auth contract.
- Rename domain types so they are Drosy-centric, not Supabase-centric.
- Update auth-related providers and screens to use Drosy API sessions.
- Ensure auth exchange and refresh calls always send installation and device metadata.

### Subscription Changes

- Add `SubscriptionRepository` and subscription-state providers.
- Surface normalized subscription state in the UI.
- Do not yet gate premium features from this data.

### Guest Mode Changes

- Keep guest mode fully local during development.
- Prepare the app to consume guest-policy metadata from config.
- Add future hooks so guest restrictions can be introduced later without another architecture rewrite.

### Cloud Account Dependency Risk

Today Google Drive and OneDrive access depend on auth-provider tokens coming directly from the auth session. That is a migration risk.

Recommended approach:

- Short term: issue tightly scoped, short-lived provider access via backend only if needed.
- Long term: move cloud-provider integration behind backend-owned connections or dedicated token exchange flows.

Do not leave the system in a state where the app permanently depends on third-party provider tokens embedded in a general-purpose auth session.

## Repo Structure Recommendation

Suggested initial backend structure:

```text
drosy-backend/
  docs/
    implement/
  src/
    index.ts
    routes/
      config.ts
      auth.ts
      me.ts
      devices.ts
      subscriptions.ts
      webhooks.ts
      admin/
        config.ts
        plans.ts
        users.ts
    middleware/
      auth.ts
      errors.ts
      logging.ts
      validation.ts
      rate-limit.ts
      cors.ts
    services/
      config-service.ts
      config-resolution.ts
      auth-service.ts
      session-service.ts
      subscription-service.ts
      identity-service.ts
      device-service.ts
      account-service.ts
    repositories/
      user-repository.ts
      session-repository.ts
      device-repository.ts
      subscription-repository.ts
      config-repository.ts
    db/
      migrations/
      schema/
    schemas/
      config-v1.json
      config.ts
      auth.ts
      subscription.ts
    crypto/
      signing.ts
      encryption.ts
  admin/
    astro.config.ts
    package.json
    tsconfig.json
    src/
      components/
        config/
          ConfigEditor.tsx
          ConfigHistory.tsx
          ConfigDiff.tsx
      pages/
        index.astro
        config/
      layouts/
      lib/
        api-client.ts
  test/
    routes/
    services/
    integration/
  wrangler.toml
  package.json
  tsconfig.json
```

## Security Requirements

- Never expose provider client secrets to the app.
- Encrypt stored provider refresh tokens at rest using AES-256-GCM with a wrapping key from Cloudflare Secrets.
- Hash refresh tokens (SHA-256) before storing them. Never store plaintext refresh tokens.
- Rotate refresh tokens on every refresh.
- Verify Supabase admin access tokens against Supabase JWKS on all `/v1/admin/*` routes.
- Authorize admin access using a Supabase admin claim such as `app_metadata.roles` containing `admin`.
- Validate a cryptographic `state` parameter on all OAuth callbacks to prevent CSRF.
- Validate webhook signatures before processing any webhook payload.
- Store only required PII. Soft-delete user records; hard-purge PII after a configurable grace period.
- Add audit logs for identity linking, unlinking, device deauthorization, account deletion, and subscription state changes.
- **Rate limiting strategy**: use Cloudflare Rate Limiting rules (configured in `wrangler.toml`) for auth and webhook endpoints. Recommended limits: 10 requests/minute on `/v1/auth/exchange`, 5 requests/minute on `/v1/auth/authorize/:provider`, 30 requests/minute on `/v1/auth/refresh`, 60 requests/minute on webhook endpoints. Adjust based on observed traffic.
- Add environment separation for sandbox and production subscription events.
- Rotate token-signing keys periodically. Old keys remain valid for verification until all tokens signed by them expire.
- Enforce device limits server-side during authenticated session issuance.
- Reject config documents that fail JSON Schema validation before they can be published.
- **CORS policy**: reject browser-origin requests on all API routes by default. Allow requests from the admin UI origin (`https://admin.drosy.app` or equivalent) on `/v1/admin/*` routes only. Native mobile clients do not use CORS.
- Hash client IP addresses (SHA-256) before storing in session records. Never store raw IPs.
- Access-token revocation is not immediate by design. Sensitive operations rely on short-lived access tokens plus immediate refresh-token revocation.

## Operational Requirements

- Structured logs with request ID and user ID when present.
- Dashboard metrics for auth success rate, config latency, token refresh errors, webhook lag, and subscription-state freshness.
- Alerting for failed webhook processing, config publish failures, and D1 migration failures.
- Replay support for failed subscription events.
- Config rollout monitoring: track which config versions are being served by selector and alert if error rates spike after a config activation.
- Optional subscription-summary cache hit rate monitoring if KV caching is enabled for `/v1/me/subscription`.
- Stale session cleanup via Cron Trigger.
- Audit log retention: archive or purge records older than 1 year via Cron Trigger. D1 storage is finite.
- Soft-deleted user PII purge via Cron Trigger after the configured grace period.

## Testing Plan

### Unit Tests

- Config JSON Schema validation against `src/schemas/config-v1.json`.
- Config selector resolution and exact-version lookup.
- Session issuance and rotation.
- Device limit enforcement logic.
- Identity linking rules (including preventing removal of last identity).
- Subscription normalization logic for all supported states, including `on_hold`.
- OAuth `state` parameter generation, storage, and validation.
- Account deletion cascade logic.
- Webhook idempotency (duplicate `source_event_id` handling).

### Integration Tests

- Full sign-in exchange flow with mocked provider responses, including `state` validation.
- Config fetch with caching, `ETag`, latest-version lookup, and exact-version lookup.
- Config draft -> validate -> publish -> rollback lifecycle.
- Webhook ingestion to queue to normalized subscription state, including duplicate event handling.
- Linked identity add/remove flow.
- Device deauthorization and session revocation.
- Account deletion: verify refresh-session revocation, device deactivation, identity unlinking, user archival, and subscription archival.
- Supabase admin auth rejection for unauthorized requests.
- CORS rejection for disallowed origins.

### App Verification

- Cold start online with remote config.
- Cold start offline with baked-in default config on first launch.
- Cold start offline with cached config on later launch.
- Guest mode with no server interaction.
- Sign-in, sign-out, refresh, and app restart.
- Device limit reached: verify user is prompted to deauthorize.
- Account deletion from the app.
- Subscription upgrade, downgrade, cancel, grace period, on-hold, and expiry reflected in the app.
- Config-driven feature flag toggling without app update.

## Risks and Decisions

### Decision 1: Upstream Identity System

Recommended: keep Supabase as a transitional upstream identity engine only if it accelerates migration. The app should still stop talking to Supabase directly.

Alternative: replace Supabase completely during the same project. This is cleaner long term, but materially slower and riskier.

### Decision 2: Subscription Source

Recommended: RevenueCat as upstream subscription-state aggregator.

Alternative: direct App Store and Play integrations. This removes a vendor but adds substantial complexity.

### Decision 3: Provider Tokens for Cloud Access

Recommended: treat direct provider-token access as transitional only.

Alternative: keep returning provider tokens through auth sessions. This preserves current behavior but locks the app into a fragile design.

### Decision 4: Config Resolution Model

Recommended: keep `/v1/config` cacheable and selector-based in v1.

Alternative: make config per-user or per-installation. This enables richer targeting, but it breaks the cacheability requirement and complicates versioning.

## Delivery Milestones

Use these as the execution sequence.

1. Backend scaffold and deployable Worker -> verify: health endpoint, bindings, migrations, Supabase-backed admin auth.
2. Public config service with admin UI -> verify: app can start from versioned remote config and cache it offline; admin can manage config via UI.
3. Drosy session model with account deletion -> verify: app auth uses backend tokens and device-aware issuance; account deletion works end-to-end.
4. Worker-owned provider sign-in -> verify: Google, Microsoft, Apple work without direct app Supabase config; OAuth state validation prevents CSRF.
5. Subscription normalization -> verify: subscription state is exposed correctly without gating premium access.
6. Production guest restrictions -> verify: policy can differ between development and production.
7. Remove transitional client dependencies -> verify: backend URL is the only embedded remote endpoint.

## Acceptance Criteria

- The app can boot using only the backend base URL.
- The app fetches and caches runtime config as JSON.
- The app can request a specific config version for debugging and rollback verification.
- The app ships with a baked-in default config and works on first launch offline.
- The app no longer requires embedded Supabase URL and anon key.
- User sign-in and session refresh work through the Drosy backend.
- OAuth callback flows validate a cryptographic `state` parameter.
- Device limits are enforced per plan for authenticated users.
- Linked identities are visible and manageable through backend APIs.
- Account deletion is supported and cascades correctly.
- Subscription state is normalized and available through `/v1/me/subscription`.
- Guest mode still works with no server interaction.
- Development guest mode remains unrestricted.
- The plan includes a path to add production guest restrictions later.
- Config changes can be deployed with versioned publish and rollback.
- Config documents pass JSON Schema validation before publish.
- Feature flags can be toggled without an app update.
- Admin UI is deployed and functional for config management.
- Webhook processing is idempotent.

## Recommended First Build Slice

Start with the smallest slice that proves the architecture:

1. Deploy Worker with `GET /healthz` and `GET /v1/config`, protected admin endpoints with Supabase-backed admin auth.
2. Deploy admin UI to Cloudflare Pages with config draft/publish/rollback management.
3. Move app bootstrap to remote config with baked-in default config and device cache.
4. Add D1 schema for users, sessions, devices, plans, subscriptions, and config documents, with all unique constraints and indexes.
5. Add `/v1/me`, `DELETE /v1/me`, and backend-issued session tokens (JWT access, opaque refresh).
6. Keep direct Supabase sign-in only temporarily until Worker-owned sign-in is ready.

This slice proves the config and session architecture without mixing in premium enforcement too early.

## Appendix: Design Inspirations

This section documents which features were inspired by which commercial and open-source systems.

### Central Config

| Feature | Inspired by | Notes |
|---|---|---|
| Baked-in client defaults | Firebase Remote Config | Ship a default JSON in the asset bundle so the app always starts |
| Immutable published config artifacts | AWS AppConfig, Azure App Configuration | Draft -> active publish flow with rollback |
| URL-addressable exact versions | CDN best practices | Exact artifact requests are cacheable and debuggable |
| ETag-based conditional fetch | Standard HTTP caching | Works for latest-version alias requests |
| Concurrent schema support | Versioned API design | `schemaVersion` and `configVersion` are separate concerns |

### Account Management

| Feature | Inspired by | Notes |
|---|---|---|
| Browser-based OAuth callback flow | Auth0, WorkOS, Supabase | Server owns provider secrets and callback handling |
| Device limit enforcement | Keycloak session limits, Auth0 session management | Server-side check on device count vs plan limit |
| Session limits per device | Keycloak `Max Sessions` | One active session per device; old session revoked on new login |
| Device deauthorization | Common account-security patterns | User-initiated; cascades to session revocation |

### Subscription Management

| Feature | Inspired by | Notes |
|---|---|---|
| Normalized state machine | RevenueCat entitlements | Abstract store differences into a single status enum |
| `on_hold` lifecycle support | Google Play RTDN | Preserve Google-specific lifecycle semantics in backend state |
| Webhook signature verification | Apple, Google, RevenueCat | Verify upstream events before processing |
| Event-first processing | App Store Server Notifications v2, RevenueCat | Store raw event, then process; enables replay on failure |
| Idempotent webhook processing | Common distributed systems practice | `UNIQUE(source_provider, source_event_id)` prevents double-processing |

### Admin UI

| Feature | Inspired by | Notes |
|---|---|---|
| Astro + React islands | Astro documentation pattern | Static shell with interactive React components where needed |
| Cloudflare Pages deployment | Cloudflare ecosystem | Zero-config deployment from the same repo |
| JSON editor with schema validation | VS Code JSON editing | Inline validation against committed JSON Schema before publish |