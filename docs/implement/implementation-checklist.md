# Drosy Backend — Implementation Checklist

Derived from: `cloudflare-workers-backend-plan.md` (rev 3, 2026-04-17)

Each task is a concrete action with the file(s) to create or modify and what the code must do. Tasks are grouped by phase. Complete each phase's verification before starting the next.

---

## Phase 0: Backend Foundation

### 0.1 — Initialize the Worker project

- [ ] Run `npm create cloudflare@latest` or manually scaffold in the repo root.
- [ ] **Create `package.json`** — dependencies: `hono` (HTTP framework), `zod` (validation), `jose` (JWT), `@cloudflare/workers-types`. Dev dependencies: `vitest`, `wrangler`, `@cloudflare/vitest-pool-workers`, `typescript`, `miniflare`.
- [ ] **Create `tsconfig.json`** — target `ES2022`, module `ESNext`, strict mode, path aliases (`@/` → `src/`).
- [ ] **Create `wrangler.toml`** — define:
  - `name = "drosy-api"`
  - `compatibility_date` (latest)
  - `[env.dev]` and `[env.production]` sections
  - `[vars]` values for `ENVIRONMENT`, `SUPABASE_PROJECT_URL`, and `SUPABASE_JWT_AUDIENCE`
  - D1 binding: `[[d1_databases]]` with `binding = "DB"`, database name `drosy`
  - KV binding: `[[kv_namespaces]]` with `binding = "CONFIG_KV"`
  - Queue producer: `[[queues.producers]]` with `binding = "WEBHOOK_QUEUE"`, queue name `subscription-webhooks`
  - Queue consumer: `[[queues.consumers]]` with queue name `subscription-webhooks`
  - Secrets (listed, not values): `TOKEN_SIGNING_WRAPPING_KEY`, `PROVIDER_TOKEN_ENCRYPTION_KEY`
  - Cron triggers: `[triggers]` with `crons = ["0 3 * * *"]` (daily cleanup)
  - Rate limiting rules for auth endpoints (see Security Requirements in plan)
- [ ] **Create `src/index.ts`** — Hono app entry point. Mount route groups, export `default` with `fetch`, `queue`, and `scheduled` handlers.
- [ ] Run `npm install` and confirm `npx wrangler dev` starts without errors.

### 0.2 — D1 database schema and migration tooling

- [ ] **Create `src/db/migrations/0001_initial_schema.sql`** — all tables from the data model:

  ```sql
  -- users
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT,
    display_name TEXT,
    avatar_url TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT,
    archived_at TEXT,
    last_seen_at TEXT
  );

  -- user_identities
  CREATE TABLE user_identities (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    provider TEXT NOT NULL,
    provider_subject TEXT NOT NULL,
    email TEXT,
    scopes_json TEXT,
    access_token_encrypted TEXT,
    refresh_token_encrypted TEXT,
    token_expires_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(provider, provider_subject)
  );
  CREATE INDEX idx_user_identities_user_id ON user_identities(user_id);

  -- sessions
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    device_id TEXT NOT NULL REFERENCES devices(id),
    refresh_token_hash TEXT NOT NULL,
    issued_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    last_seen_at TEXT,
    revoked_at TEXT,
    app_version TEXT,
    platform TEXT,
    ip_hash TEXT
  );
  CREATE INDEX idx_sessions_user_device ON sessions(user_id, device_id);
  CREATE INDEX idx_sessions_refresh_token ON sessions(refresh_token_hash);

  -- devices
  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    installation_id TEXT NOT NULL,
    device_name TEXT,
    platform TEXT,
    app_version TEXT,
    push_token TEXT,
    locale TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    last_seen_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    deactivated_at TEXT,
    UNIQUE(user_id, installation_id)
  );
  CREATE INDEX idx_devices_user_active ON devices(user_id, is_active);

  -- plans
  CREATE TABLE plans (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    limits_json TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- subscriptions
  CREATE TABLE subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    plan_id TEXT NOT NULL REFERENCES plans(id),
    source_provider TEXT NOT NULL,
    source_customer_id TEXT,
    source_subscription_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'inactive',
    current_period_start TEXT,
    current_period_end TEXT,
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
    trial_end TEXT,
    environment TEXT NOT NULL DEFAULT 'production',
    last_event_at TEXT,
    archived_at TEXT,
    archived_reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(source_provider, source_subscription_id)
  );
  CREATE INDEX idx_subscriptions_user ON subscriptions(user_id);

  -- subscription_events
  CREATE TABLE subscription_events (
    id TEXT PRIMARY KEY,
    subscription_id TEXT REFERENCES subscriptions(id),
    source_provider TEXT NOT NULL,
    source_event_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    effective_at TEXT,
    payload_json TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    processed_at TEXT,
    UNIQUE(source_provider, source_event_id)
  );

  -- config_documents
  CREATE TABLE config_documents (
    id TEXT PRIMARY KEY,
    environment TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    config_version TEXT NOT NULL,
    platform TEXT NOT NULL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    payload_json TEXT NOT NULL,
    etag TEXT NOT NULL,
    published_at TEXT,
    published_by TEXT,
    supersedes_config_version TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(environment, schema_version, platform, channel, config_version)
  );

  -- audit_log
  CREATE TABLE audit_log (
    id TEXT PRIMARY KEY,
    actor_type TEXT NOT NULL,
    actor_id TEXT,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    details_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_audit_target ON audit_log(target_type, target_id);

  -- signing_keys
  CREATE TABLE signing_keys (
    id TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    algorithm TEXT NOT NULL,
    public_key TEXT NOT NULL,
    private_key_encrypted TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    rotated_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  ```

- [ ] **Create `src/db/migrations/0002_seed_plans.sql`** — seed the default `free` plan:

  ```sql
  INSERT INTO plans (id, code, display_name, limits_json, is_active, sort_order)
  VALUES ('plan_free', 'free', 'Free', '{"cloudAccounts":0,"maxDevices":1}', 1, 0);
  ```

- [ ] Add migration commands to `package.json` scripts:
  ```json
  "db:migrate:local": "wrangler d1 migrations apply drosy --local",
  "db:migrate:dev": "wrangler d1 migrations apply drosy --env dev --remote",
  "db:migrate:prod": "wrangler d1 migrations apply drosy --env production --remote"
  ```
- [ ] Run `npm run db:migrate:local` and verify all tables are created.

### 0.3 — Env type bindings

- [ ] **Create `src/env.ts`** — TypeScript interface for the Worker environment:

  ```typescript
  export interface Env {
    DB: D1Database;
    CONFIG_KV: KVNamespace;
    WEBHOOK_QUEUE: Queue;
    TOKEN_SIGNING_WRAPPING_KEY: string;
    PROVIDER_TOKEN_ENCRYPTION_KEY: string;
    ENVIRONMENT: string; // 'development' | 'production'
    SUPABASE_PROJECT_URL: string;
    SUPABASE_JWT_AUDIENCE: string;
  }
  ```

### 0.4 — Middleware stack

- [ ] **Create `src/middleware/logging.ts`** — generate a unique `requestId` (UUID v4) per request. Attach it to context. Log method, path, status, and duration on response. Include `userId` when present.
- [ ] **Create `src/middleware/errors.ts`** — global error handler. Catch thrown errors, map known error types (validation, auth, not-found, conflict) to HTTP status codes. Return structured JSON: `{ error: string, message: string, requestId: string }`. Log unexpected errors with stack traces.
- [ ] **Create `src/middleware/validation.ts`** — helper that takes a Zod schema and returns Hono middleware that validates `c.req.json()` or `c.req.query()`. On failure, return `400` with Zod error details.
- [ ] **Create `src/middleware/auth.ts`** — two middleware functions:
  1. `requireAdminSupabase` — verify `Authorization: Bearer <supabase-access-token>` against Supabase JWKS for `env.SUPABASE_PROJECT_URL`, validate issuer and audience, then authorize only users whose Supabase claims indicate admin privileges (recommended: `app_metadata.roles` contains `admin`). Return `401` if missing or invalid, `403` if authenticated but not an admin.
  2. `requireAuth` — placeholder that returns `501` until Phase 2 implements Drosy JWT validation.
- [ ] **Create `src/middleware/cors.ts`** — CORS middleware. Default: reject all browser-origin requests. Allow configurable origin for admin UI (`https://admin.drosy.app`). Allow only on `/v1/admin/*` routes. Set `Access-Control-Allow-Methods`, `Access-Control-Allow-Headers`, `Access-Control-Max-Age`.
- [ ] **Create `src/middleware/rate-limit.ts`** — placeholder module. Actual rate limiting uses Cloudflare Rate Limiting rules in `wrangler.toml`. This file documents the strategy and exports constants for the configured limits for reference in tests.

### 0.5 — Health endpoint

- [ ] **Create `src/routes/health.ts`** — `GET /healthz` route:
  - Execute `SELECT 1` on D1 to confirm database connectivity.
  - Return `200 { status: "ok", timestamp: "...", environment: "..." }`.
  - On D1 failure, return `503 { status: "degraded", ... }`.

### 0.6 — Wire up the app entry point

- [ ] **Update `src/index.ts`** — mount middleware in order: logging → CORS → errors. Mount routes: `/healthz`, `/v1/admin/*` (behind `requireAdminSupabase`). Export fetch handler.
- [ ] Add `package.json` scripts:
  ```json
  "dev": "wrangler dev",
  "deploy:dev": "wrangler deploy --env dev",
  "deploy:prod": "wrangler deploy --env production",
  "test": "vitest",
  "typecheck": "tsc --noEmit"
  ```

### 0.7 — Test infrastructure

- [ ] **Create `vitest.config.ts`** — configure `@cloudflare/vitest-pool-workers`. Point at `wrangler.toml` for bindings.
- [ ] **Create `test/helpers/test-env.ts`** — helper that creates a test environment with miniflare bindings (in-memory D1, KV).
- [ ] **Create `test/routes/health.test.ts`** — test `GET /healthz` returns `200` with `status: "ok"`.
- [ ] **Create `test/middleware/auth.test.ts`** — test admin auth middleware rejects missing or invalid Supabase tokens, rejects authenticated non-admin users, and accepts valid Supabase admin tokens.

### Phase 0 — Verification

- [ ] `npx wrangler dev` serves `/healthz` locally.
- [ ] `npm test` passes.
- [ ] `npm run deploy:dev` succeeds to Cloudflare.
- [ ] `npm run db:migrate:dev` applies migrations to remote D1.
- [ ] Admin-protected routes reject requests without a valid Supabase admin bearer token.

---

## Phase 1: Central Config

### 1.1 — Config JSON Schema

- [ ] **Create `src/schemas/config-v1.json`** — JSON Schema (draft 2020-12) defining the config response shape for `schemaVersion: 1`. Properties: `schemaVersion`, `configVersion`, `publishedAt`, `environment`, `platform`, `channel`, `minimumSupported` (object with `version`), `upgradePolicy` (object with `mode` enum `soft|hard`, `targetVersion`), `features` (object with boolean flags), `auth` (object with `providers` array, `guestMode` object), `plans` (array of plan objects), `urls` (object), `maintenance` (object with `enabled`, `message`, `allowedVersions`). Mark `schemaVersion`, `configVersion`, `environment`, `platform`, `channel` as required.

### 1.2 — Config Zod schemas

- [ ] **Create `src/schemas/config.ts`** — Zod schemas:
  - `configQuerySchema` — validates `GET /v1/config` query params: `schemaVersion` (coerce to integer, required), `platform` (enum: `android`, `ios`, `windows`, `macos`, required), `channel` (enum: `stable`, `beta`, `internal`, required), `configVersion` (string, optional).
  - `createConfigDraftSchema` — validates `POST /v1/admin/config` body: `environment`, `schemaVersion`, `platform`, `channel`, `configVersion`, `payloadJson` (the config document as a JSON object).
  - `publishConfigSchema` — validates `POST /v1/admin/config/:id/publish` body: `channel` (optional, for cross-channel promotion).

### 1.3 — Config repository

- [ ] **Create `src/repositories/config-repository.ts`** — D1 queries:
  - `createDraft(db, doc)` — `INSERT INTO config_documents` with `status='draft'`, generate `id` (prefixed `cfg_` + nanoid), compute `etag` as SHA-256 of `payload_json`.
  - `findById(db, id)` — `SELECT * FROM config_documents WHERE id = ?`.
  - `findActiveForSelector(db, { environment, schemaVersion, platform, channel })` — `SELECT * FROM config_documents WHERE status='active' AND environment=? AND schema_version=? AND platform=? AND channel=? ORDER BY published_at DESC LIMIT 1`.
  - `findByExactVersion(db, { environment, schemaVersion, platform, channel, configVersion })` — `SELECT * WHERE ... AND config_version=?`.
  - `activate(db, id, publishedBy)` — in a transaction: set previous active to `archived`, set this document to `active`, set `published_at` and `published_by`, record `supersedes_config_version`.
  - `listHistory(db, { environment, schemaVersion, platform, channel, limit, offset })` — paginated list ordered by `created_at DESC`.

### 1.4 — Config service

- [ ] **Create `src/services/config-service.ts`** — business logic:
  - `createDraft(env, input)` — validate `input.payloadJson` against JSON Schema (`config-v1.json`) using `ajv`. If invalid, throw validation error with details. Call `configRepository.createDraft()`.
  - `publish(env, configId, publishedBy)` — load draft, verify status is `draft`, publish to D1 via `configRepository.activate()`, write to KV at both exact key (`config:{env}:{sv}:{platform}:{channel}:{cv}`) and current alias key (`config:{env}:{sv}:{platform}:{channel}:current`).
  - `rollback(env, configId, publishedBy)` — load document (any status), re-activate it for its selector. Effectively republishes a prior artifact.
  - `resolve(env, query)` — if `configVersion` is provided, fetch exact from KV (fall back to D1). If not, fetch current alias from KV (fall back to D1). Return payload, etag, and cache-control headers.

### 1.5 — Config resolution helper

- [ ] **Create `src/services/config-resolution.ts`** — pure functions:
  - `buildKvKey({ environment, schemaVersion, platform, channel, configVersion? })` — returns the KV key string. If `configVersion` is absent, returns the current alias key.
  - `buildEtag(payloadJson)` — SHA-256 hex digest of the JSON string.
  - `buildCacheHeaders(isExactVersion)` — returns `Cache-Control` and `ETag` headers. Exact version: `public, max-age=31536000, immutable`. Latest alias: `public, max-age=60, stale-while-revalidate=300`.

### 1.6 — Config routes

- [ ] **Create `src/routes/config.ts`** — public route group:
  - `GET /v1/config` — validate query with `configQuerySchema`. Check `If-None-Match` against resolved ETag; if match, return `304`. Otherwise call `configService.resolve()` and return `200` with the payload, `ETag`, and `Cache-Control` headers.

- [ ] **Create `src/routes/admin/config.ts`** — admin route group (behind `requireAdminSupabase`):
  - `POST /v1/admin/config` — validate body with `createConfigDraftSchema`. Call `configService.createDraft()`. Return `201` with the created document.
  - `POST /v1/admin/config/:id/publish` — call `configService.publish()`. Return `200`.
  - `POST /v1/admin/config/:id/rollback` — call `configService.rollback()`. Return `200`.
  - `GET /v1/admin/config/history` — validate query params (environment, schemaVersion, platform, channel, limit, offset). Call `configRepository.listHistory()`. Return `200` with paginated list.
  - `GET /v1/admin/config/:id` — call `configRepository.findById()`. Return `200` or `404`.

### 1.7 — Wire config routes

- [ ] **Update `src/index.ts`** — mount config public routes at `/v1/config`. Mount admin config routes at `/v1/admin/config` behind `requireAdminSupabase`.

### 1.8 — Config tests

- [ ] **Create `test/services/config-service.test.ts`** — unit tests:
  - Draft creation with valid payload succeeds.
  - Draft creation with payload violating JSON Schema fails with validation error.
  - Publish transitions draft to active and writes KV.
  - Publish fails if document is not in draft status.
  - Rollback reactivates a previously active or archived document.
  - Resolve returns exact version when `configVersion` is specified.
  - Resolve returns latest active when `configVersion` is omitted.
  - Resolve returns `null` for nonexistent selector.

- [ ] **Create `test/routes/config.test.ts`** — integration tests:
  - `GET /v1/config` with valid selectors returns `200` with correct payload.
  - `GET /v1/config` with `If-None-Match` matching ETag returns `304`.
  - `GET /v1/config` with `configVersion` returns exact immutable artifact.
  - `GET /v1/config` with unknown selector returns `404`.
  - `GET /v1/config` with missing required params returns `400`.
  - Admin CRUD lifecycle: create draft → publish → verify public endpoint returns it → rollback → verify public endpoint returns prior version.
  - Admin endpoints reject requests without valid Supabase admin auth.

### 1.9 — Admin UI scaffold

- [ ] **Create `admin/package.json`** — dependencies: `astro`, `@astrojs/react`, `@astrojs/cloudflare`, `react`, `react-dom`, `@monaco-editor/react` (JSON editor), `ajv` (client-side schema validation), `@supabase/supabase-js`. Dev dependencies: `typescript`, `@types/react`.
- [ ] **Create `admin/astro.config.ts`** — Astro config with React integration and Cloudflare adapter for Pages.
- [ ] **Create `admin/tsconfig.json`** — extend Astro's strict config.
- [ ] **Create `admin/src/layouts/AdminLayout.astro`** — base HTML layout with navigation sidebar (Config link).
- [ ] **Create `admin/src/lib/supabase-client.ts`** — initialize the browser Supabase client using `PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
- [ ] **Create `admin/src/lib/api-client.ts`** — typed HTTP client for the backend admin API. Constructor takes `baseUrl` and an async token getter. Methods: `createConfigDraft(body)`, `publishConfig(id)`, `rollbackConfig(id)`, `getConfigHistory(params)`, `getConfig(id)`. All methods set `Authorization: Bearer <supabase-access-token>`.
- [ ] **Create `admin/src/components/auth/AdminGate.tsx`** — require Supabase sign-in before rendering admin pages. Show a sign-in flow for anonymous users and an authorization error for signed-in users who are not admins.
- [ ] **Create `admin/src/components/config/ConfigEditor.tsx`** — React component:
  - Monaco editor for JSON editing.
  - Form fields for `environment`, `schemaVersion`, `platform`, `channel`, `configVersion`.
  - "Validate" button: runs `ajv` against the embedded `config-v1.json` schema. Shows inline errors.
  - "Save Draft" button: calls `apiClient.createConfigDraft()`.
  - "Publish" button: calls `apiClient.publishConfig()` with confirmation dialog.
- [ ] **Create `admin/src/components/config/ConfigHistory.tsx`** — React component:
  - Fetches paginated config history from admin API.
  - Table: `configVersion`, `status`, `channel`, `platform`, `publishedAt`, `publishedBy`.
  - Row actions: "View", "Rollback" (with confirmation).
- [ ] **Create `admin/src/components/config/ConfigDiff.tsx`** — React component:
  - Takes two config payloads as props.
  - Renders a side-by-side JSON diff (use a simple line-by-line diff or `json-diff` library).
- [ ] **Create `admin/src/pages/index.astro`** — dashboard landing page. Links to config management.
- [ ] **Create `admin/src/pages/config/index.astro`** — config management page. Wrap the page in `AdminGate` and render `ConfigHistory` and `ConfigEditor` as React islands.
- [ ] **Create `admin/src/pages/config/[id].astro`** — config detail/diff page. Wrap the page in `AdminGate`, fetch the document by ID, and render the payload with a diff against the superseded version.
- [ ] Copy `src/schemas/config-v1.json` into `admin/src/schemas/config-v1.json` (or reference via shared path) so the admin UI can validate locally before sending to the API.
- [ ] Add to `admin/package.json` scripts:
  ```json
  "dev": "astro dev",
  "build": "astro build",
  "preview": "astro preview"
  ```
- [ ] Verify `cd admin && npm run dev` starts and loads the config editor page.

### Phase 1 — Verification

- [ ] `GET /v1/config?schemaVersion=1&platform=android&channel=stable` returns the latest published config or `404` if none.
- [ ] Create a draft via admin API, publish it, then `GET /v1/config` returns it.
- [ ] Exact-version request with `configVersion` returns the immutable artifact with long-lived cache headers.
- [ ] `If-None-Match` with matching ETag returns `304`.
- [ ] Invalid config payloads are rejected at draft creation.
- [ ] Admin UI can create, validate, publish, and rollback config.
- [ ] All tests pass.

---

## Phase 2: Account API and Session Model

### 2.1 — Crypto utilities

- [ ] **Create `src/crypto/encryption.ts`** — functions:
  - `encrypt(plaintext, wrappingKey)` — AES-256-GCM encryption. Generate random 12-byte IV. Return `iv:ciphertext:tag` as a base64-encoded string.
  - `decrypt(encryptedString, wrappingKey)` — reverse of encrypt.
  - Use Web Crypto API (`crypto.subtle`) — available in Workers runtime.

- [ ] **Create `src/crypto/signing.ts`** — functions:
  - `generateSigningKeyPair(algorithm)` — generate Ed25519 or RS256 keypair using Web Crypto. Return `{ publicKey, privateKey }` as exportable JWK.
  - `encryptPrivateKey(privateKeyJwk, wrappingKey)` — encrypt with `encrypt()`.
  - `decryptPrivateKey(encryptedKey, wrappingKey)` — decrypt and parse JWK.
  - `signAccessToken(payload, privateKey, keyId)` — create JWT with `jose`. Set `kid` in header.
  - `verifyAccessToken(token, publicKeys)` — verify JWT signature against any active public key. Return decoded payload or throw.
  - `generateRefreshToken()` — 256-bit random bytes, return as hex string.
  - `hashRefreshToken(token)` — SHA-256 hex digest.

- [ ] **Create `test/crypto/encryption.test.ts`** — round-trip encrypt/decrypt, verify different plaintexts produce different ciphertexts.
- [ ] **Create `test/crypto/signing.test.ts`** — generate keypair, sign JWT, verify JWT, verify expired JWT fails, verify wrong key fails.

### 2.2 — ID generation

- [ ] **Create `src/utils/id.ts`** — export `generateId(prefix)` using `nanoid` (or `crypto.randomUUID()`). Prefixes: `usr_`, `ses_`, `dev_`, `ide_`, `cfg_`, `sub_`, `evt_`, `key_`, `aud_`.

### 2.3 — Repositories

- [ ] **Create `src/repositories/user-repository.ts`** — D1 queries:
  - `create(db, { id, email, displayName, avatarUrl })` — INSERT.
  - `findById(db, id)` — SELECT, excluding soft-deleted (`deleted_at IS NULL`).
  - `findByIdentity(db, provider, providerSubject)` — JOIN with `user_identities`.
  - `update(db, id, fields)` — UPDATE `display_name`, `avatar_url`, `updated_at`.
  - `softDelete(db, id)` — SET `deleted_at = datetime('now')`, `archived_at = datetime('now')`.
  - `findSoftDeletedBefore(db, cutoffDate)` — for post-grace-period PII redaction.
  - `redactPersonalData(db, id)` — null or redact non-compliance-critical profile fields after the grace period while retaining the archived user row.

- [ ] **Create `src/repositories/session-repository.ts`** — D1 queries:
  - `create(db, session)` — INSERT.
  - `findByRefreshTokenHash(db, hash)` — SELECT including JOIN to user.
  - `findActiveByUserAndDevice(db, userId, deviceId)` — SELECT WHERE `revoked_at IS NULL AND expires_at > datetime('now')`.
  - `revoke(db, sessionId)` — SET `revoked_at`.
  - `revokeAllForUser(db, userId)` — UPDATE WHERE user_id.
  - `revokeAllForDevice(db, deviceId)` — UPDATE WHERE device_id.
  - `updateLastSeen(db, sessionId, ipHash)` — UPDATE `last_seen_at`, `ip_hash`.

- [ ] **Create `src/repositories/device-repository.ts`** — D1 queries:
  - `upsert(db, device)` — INSERT OR UPDATE on `(user_id, installation_id)`. Update `device_name`, `platform`, `app_version`, `locale`, `last_seen_at`, set `is_active = 1`.
  - `countActive(db, userId)` — `SELECT COUNT(*) FROM devices WHERE user_id=? AND is_active=1`.
  - `listActive(db, userId)` — SELECT all active devices.
  - `deactivate(db, deviceId)` — SET `is_active = 0`, `deactivated_at`.
  - `findById(db, deviceId)` — SELECT.

### 2.4 — Session service

- [ ] **Create `src/services/session-service.ts`** — business logic:
  - `issueSession(env, { userId, deviceMeta, ipHash })`:
    1. `deviceRepository.upsert()` — get or create device.
    2. `deviceRepository.countActive(userId)` — check against plan's `maxDevices`.
    3. If over limit, throw `DeviceLimitExceeded` error with list of active devices.
    4. Revoke any existing session for this user+device (`sessionRepository.findActiveByUserAndDevice()` then `revoke()`).
    5. `generateRefreshToken()`, `hashRefreshToken()`.
    6. Load active signing key from `signing_keys` table, decrypt private key.
    7. `signAccessToken()` with `{ sub: userId, did: deviceId, jti: sessionId }`.
    8. `sessionRepository.create()`.
    9. Return `{ accessToken, refreshToken, expiresIn }`.
  - `refreshSession(env, { refreshToken, deviceMeta, ipHash })`:
    1. Hash the provided refresh token.
    2. `sessionRepository.findByRefreshTokenHash()`.
    3. Validate: not revoked, not expired, user not soft-deleted.
    4. Rotate: generate new refresh token, revoke old session, create new session.
    5. Update device metadata via `deviceRepository.upsert()`.
    6. Re-check device limits.
    7. Return new `{ accessToken, refreshToken, expiresIn }`.
  - `revokeSession(env, sessionId)` — revoke single session.
  - `revokeAllForUser(env, userId)` — revoke all sessions.
  - Document in code and tests that access-token revocation is bounded by JWT expiry. Revocation acts immediately on refresh-token reuse and new session issuance, not on already-issued access tokens.

### 2.5 — Account service

- [ ] **Create `src/services/account-service.ts`** — business logic:
  - `getProfile(env, userId)` — `userRepository.findById()`.
  - `updateProfile(env, userId, fields)` — `userRepository.update()`. Audit log.
  - `deleteAccount(env, userId)`:
    1. `sessionRepository.revokeAllForUser()`.
    2. Deactivate all devices: query active devices, `deviceRepository.deactivate()` each.
    3. Unlink identities used for future sign-in.
    4. Soft-delete and archive user: `userRepository.softDelete()`.
    5. Archive subscriptions for the user: set `archived_at` and `archived_reason = 'account_deleted'`, but retain `user_id`, provider IDs, and `subscription_events` for compliance.
    6. Write audit log entry: `{ action: 'account_deleted', targetType: 'user', targetId: userId }`.
    7. After the grace period, call `userRepository.redactPersonalData()` rather than deleting the row.

### 2.6 — Auth middleware (JWT validation)

- [ ] **Update `src/middleware/auth.ts`** — implement `requireAuth`:
  1. Extract `Authorization: Bearer <token>` header.
  2. Load all active signing keys' public keys from D1 (cache in-memory for the request lifecycle or in a module-level variable with short TTL).
  3. `verifyAccessToken(token, publicKeys)`.
  4. On success, set `c.set('userId', payload.sub)` and `c.set('deviceId', payload.did)` on context.
  5. On failure, return `401`.
  - Do not query D1 on every request for revocation status. Stateless validation is intentional; revoked access tokens may remain valid until expiry.

### 2.7 — Auth routes (exchange, refresh, logout)

- [ ] **Create `src/schemas/auth.ts`** — Zod schemas:
  - `exchangeSchema` — `{ code: string, installationId: string, deviceName: string, platform: string, appVersion: string, locale?: string }`.
  - `refreshSchema` — `{ refreshToken: string, installationId: string, deviceName: string, platform: string, appVersion: string, locale?: string }`.

- [ ] **Create `src/routes/auth.ts`** — route group:
  - `GET /v1/auth/providers` — return static list from config or hardcoded: `{ providers: ["google", "microsoft", "apple"] }`. Public endpoint.
  - `POST /v1/auth/exchange` — validate body. For Phase 2, this accepts a temporary exchange code (generated in Phase 3). For now, create a test-only path that accepts `{ testUserId }` in dev environment. Call `sessionService.issueSession()`. Return tokens.
  - `POST /v1/auth/refresh` — validate body. Call `sessionService.refreshSession()`. Return new tokens.
  - `POST /v1/auth/logout` — requires auth. Call `sessionService.revokeSession()` for the current session. Return `204`.

### 2.8 — Account routes

- [ ] **Create `src/routes/me.ts`** — route group (all behind `requireAuth`):
  - `GET /v1/me` — `accountService.getProfile()`. Return `200` with user profile.
  - `PATCH /v1/me` — validate body (Zod: `displayName?`, `avatarUrl?`). `accountService.updateProfile()`. Return `200`.
  - `DELETE /v1/me` — `accountService.deleteAccount()`. Return `204`.

- [ ] **Create `src/routes/devices.ts`** — route group (behind `requireAuth`):
  - `GET /v1/me/devices` — `deviceRepository.listActive()` for the authenticated user. Return `200`.
  - `DELETE /v1/me/devices/:deviceId` — verify device belongs to user. `deviceRepository.deactivate()`. `sessionRepository.revokeAllForDevice()`. Audit log. Return `204`.

### 2.9 — Signing key bootstrap

- [ ] **Create `src/db/migrations/0003_seed_signing_key.sql`** — NOT a SQL seed. Instead:
- [ ] **Create `src/scripts/bootstrap-signing-key.ts`** — standalone script (run via `wrangler d1 execute` or a one-off Worker route):
  1. Generate Ed25519 keypair.
  2. Export public key as JWK.
  3. Encrypt private key with `TOKEN_SIGNING_WRAPPING_KEY`.
  4. INSERT into `signing_keys` with `purpose='access_token'`, `algorithm='EdDSA'`, `is_active=1`.
  - This script must be run once per environment after initial deployment.

### 2.10 — Wire routes

- [ ] **Update `src/index.ts`** — mount `/v1/auth/*` routes (public). Mount `/v1/me`, `/v1/me/devices` (behind `requireAuth`).

### 2.11 — Account and session tests

- [ ] **Create `test/services/session-service.test.ts`**:
  - Issue session succeeds and returns valid JWT.
  - Issue session enforces device limit, returns `409` with device list.
  - Issue session on same device revokes previous session.
  - Refresh rotates token, old token is invalid.
  - Refresh fails for revoked session.
  - Refresh fails for expired session.

- [ ] **Create `test/services/account-service.test.ts`**:
  - Get profile returns user data.
  - Update profile changes fields.
  - Delete account: refresh sessions revoked, devices deactivated, user archived, subscriptions archived and retained.
  - Delete account: audit log entry created.

- [ ] **Create `test/routes/me.test.ts`**:
  - `GET /v1/me` returns profile for authenticated user.
  - `GET /v1/me` returns `401` without auth.
  - `PATCH /v1/me` updates display name.
  - `DELETE /v1/me` archives the account and preserves retained compliance records.
  - `GET /v1/me/devices` returns device list.
  - `DELETE /v1/me/devices/:id` deactivates device and revokes sessions.

- [ ] **Create `test/routes/auth.test.ts`**:
  - `POST /v1/auth/refresh` with valid token returns new tokens.
  - `POST /v1/auth/refresh` with invalid token returns `401`.
  - `POST /v1/auth/logout` revokes current session.
  - Logged-out refresh token cannot be used again.

### 2.12 — Document revocation semantics

- [ ] **Update auth and API docs** — explicitly state that logout, device deauthorization, and account deletion revoke refresh tokens immediately, while access tokens remain valid until expiry for at most 15 minutes.

### Phase 2 — Verification

- [ ] Authenticated requests with valid JWT succeed.
- [ ] Invalid/expired JWTs return `401`.
- [ ] Token refresh works and rotates the refresh token.
- [ ] Device limit enforcement returns `409` when exceeded.
- [ ] Account deletion archives the user and subscriptions without breaking historical references.
- [ ] Logged-out or revoked refresh tokens are rejected immediately.
- [ ] Guest mode (no auth header) still works for public endpoints.
- [ ] All tests pass.

---

## Phase 3: Provider Sign-In Behind Worker

### 3.1 — OAuth state management

- [ ] **Create `src/services/auth-service.ts`** — OAuth flow logic:
  - `generateAuthUrl(env, provider, redirectUri)`:
    1. Generate 32-byte random `state` nonce.
    2. Store in KV: key `oauth_state:{state}`, value `{ provider, createdAt }`, TTL 600 seconds (10 minutes).
    3. Build provider-specific authorize URL with `client_id`, `redirect_uri`, `scope`, `state`, `response_type=code`.
    4. Return the URL.
  - `validateCallback(env, { provider, code, state })`:
    1. Read and delete `oauth_state:{state}` from KV. If missing, throw CSRF error.
    2. Verify stored provider matches the callback provider.
    3. Exchange `code` for tokens with the provider's token endpoint using `client_secret` from Cloudflare Secrets.
    4. Fetch user profile from provider (Google userinfo, Microsoft Graph /me, Apple ID token).
    5. Find or create user in D1 via `userRepository.findByIdentity()` / `userRepository.create()`.
    6. Upsert identity in `user_identities` with encrypted provider tokens.
    7. Generate a one-time exchange code, store in KV with TTL 60 seconds: `exchange_code:{code}` → `{ userId }`.
    8. Return the exchange code and the app deep link URL.
  - `exchangeCode(env, { code, deviceMeta, ipHash })`:
    1. Read and delete `exchange_code:{code}` from KV.
    2. If missing, throw invalid code error.
    3. Call `sessionService.issueSession()`.
    4. Return tokens.

### 3.2 — Provider-specific OAuth configs

- [ ] **Create `src/services/providers/google.ts`** — Google OAuth URLs, base identity scopes (`openid email profile`), incremental cloud scopes (`https://www.googleapis.com/auth/drive.readonly`), token exchange, userinfo fetch.
- [ ] **Create `src/services/providers/microsoft.ts`** — Microsoft OAuth URLs (Azure AD common endpoint), base identity scopes (`openid profile email User.Read`), incremental cloud scopes (`Files.Read offline_access`), token exchange, Microsoft Graph `/me` fetch.
- [ ] **Create `src/services/providers/apple.ts`** — Apple Sign-In URLs, scopes (`name email`), ID token verification (verify against Apple's JWKS), extract user info from ID token.
- [ ] Add Cloudflare Secrets (per provider): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`.
- [ ] Update `src/env.ts` with these secret bindings.

### 3.3 — Auth routes (full flow)

- [ ] **Update `src/routes/auth.ts`**:
  - `GET /v1/auth/authorize/:provider` — validate provider is `google|microsoft|apple`. Call `authService.generateAuthUrl()`. Return `302` redirect to provider.
  - `GET /v1/auth/callback/:provider` — extract `code` and `state` from query params. Call `authService.validateCallback()`. Redirect to app deep link: `academy.nile.drosy://auth/callback?code={exchangeCode}`.
  - `POST /v1/auth/exchange` — update to call `authService.exchangeCode()` with the one-time code from the app.

### 3.4 — Identity service

- [ ] **Create `src/services/identity-service.ts`**:
  - `listIdentities(env, userId)` — query `user_identities` for user. Return without encrypted tokens.
  - `linkIdentity(env, userId, provider, purpose)` — initiate OAuth flow for linking. Similar to sign-in but attaches to existing user instead of creating new. `purpose` determines whether the flow requests identity-only scopes or cloud-access scopes.
  - `unlinkIdentity(env, userId, identityId)`:
    1. Verify identity belongs to user.
    2. Count remaining identities. If this is the last one, reject with error.
    3. DELETE from `user_identities`.
    4. Audit log.

### 3.5 — Identity routes

- [ ] **Create or update `src/routes/me.ts`** — add identity endpoints (behind `requireAuth`):
  - `GET /v1/me/identities` — `identityService.listIdentities()`. Return `200`.
  - `POST /v1/me/identities/:provider/link` — accept an optional `purpose` such as `signin` or `cloud_access`, then initiate the correct OAuth flow. Return `302` or URL to open in browser.
  - `DELETE /v1/me/identities/:identityId` — `identityService.unlinkIdentity()`. Return `204`.

### 3.6 — Transitional provider token endpoint

- [ ] **Create `src/routes/provider-tokens.ts`** — route (behind `requireAuth`):
  - `POST /v1/me/provider-token/:provider` — validate provider is `google|microsoft`.
    1. Look up identity for user + provider.
    2. If the linked identity does not include the required cloud scopes, return `409` with `{ error: "additional_consent_required" }`.
    3. If `token_expires_at` is past, refresh with provider using stored refresh token.
    4. If refresh fails (token revoked), return `401` with `{ error: "relink_required" }`.
    5. Encrypt and store updated tokens.
    6. Return `{ accessToken, expiresAt, scopes }`.
    7. Rate-limit: 10 req/min per user per provider.

### 3.7 — Auth tests

- [ ] **Create `test/services/auth-service.test.ts`**:
  - `generateAuthUrl` produces valid URL with state.
  - `validateCallback` rejects missing/invalid state (CSRF protection).
  - `validateCallback` rejects expired state.
  - `validateCallback` with valid state creates user and exchange code.
  - `exchangeCode` returns tokens and deletes the code.
  - `exchangeCode` with reused code fails.

- [ ] **Create `test/routes/auth-flow.test.ts`** — integration:
  - Full flow: authorize → callback (mocked provider) → exchange → get `/v1/me`.
  - CSRF: callback with wrong state → `403`.
  - Duplicate callback with same state → second fails.

- [ ] **Create `test/services/identity-service.test.ts`**:
  - List identities returns correct data.
  - Unlink succeeds when multiple identities exist.
  - Unlink rejected when it's the last identity.
  - Linking with `purpose=cloud_access` requests the cloud scope set.

- [ ] **Create `test/routes/provider-tokens.test.ts`**:
  - Missing cloud scopes returns `409 additional_consent_required`.
  - Valid linked identity returns a scoped provider token.
  - Revoked provider refresh token returns `401 relink_required`.

### Phase 3 — Verification

- [ ] Google, Microsoft, Apple sign-in work end to end (with real or mocked providers).
- [ ] State parameter prevents CSRF on callbacks.
- [ ] Exchange codes are single-use and time-limited.
- [ ] Linked identities appear in `GET /v1/me/identities`.
- [ ] Identity unlinking works with safety check.
- [ ] Google and Microsoft request cloud scopes only when the flow explicitly requires cloud access.
- [ ] Transitional provider token endpoint returns valid tokens.
- [ ] All tests pass.

---

## Phase 4: Subscription State

### 4.1 — Subscription schemas

- [ ] **Create `src/schemas/subscription.ts`** — Zod schemas:
  - `subscriptionStatusEnum` — `z.enum(['inactive','trialing','active','grace_period','on_hold','paused','canceled','expired'])`.
  - `webhookPayloadSchema` — loose validation: `{ event_type: string, ... }` (specifics depend on RevenueCat schema).
  - `planSchema` — for admin `POST /v1/admin/plans`.

### 4.2 — Subscription repository

- [ ] **Create `src/repositories/subscription-repository.ts`** — D1 queries:
  - `findByUser(db, userId)` — SELECT subscription JOIN plan.
  - `findBySourceId(db, sourceProvider, sourceSubscriptionId)` — for webhook processing.
  - `upsert(db, subscription)` — INSERT OR UPDATE on `(source_provider, source_subscription_id)`.
  - `archiveByUser(db, userId, reason)` — UPDATE `archived_at` and `archived_reason` for the user's subscriptions.
  - `storeEvent(db, event)` — INSERT into `subscription_events` with `ON CONFLICT(source_provider, source_event_id) DO NOTHING`. Return whether it was inserted (for idempotency).
  - `markEventProcessed(db, eventId)` — SET `processed_at`.
  - `findUnprocessedEvents(db, limit)` — for replay/reconciliation.

### 4.3 — Subscription service

- [ ] **Create `src/services/subscription-service.ts`**:
  - `getSubscription(env, userId)` — `subscriptionRepository.findByUser()`. Map to app-facing response shape.
  - `processWebhookEvent(env, sourceProvider, rawPayload)`:
    1. Store raw event via `subscriptionRepository.storeEvent()`. If duplicate (already existed), return early.
    2. Normalize the event: map RevenueCat event types to Drosy status enum.
    3. Upsert subscription record.
    4. Mark event as processed.
    5. If KV cache is used, invalidate `subscription:{userId}` key.
    6. Audit log.
  - `reconcile(env)` — cron job handler: fetch unprocessed events, re-process. Fetch active subscriptions and compare with upstream (if API available).

### 4.4 — Webhook verification

- [ ] **Create `src/services/webhook-verification.ts`**:
  - `verifyRevenueCatWebhook(request, secret)` — check `X-RevenueCat-Webhook-Auth-Token` header matches secret.
  - `verifyAppleWebhook(request)` — verify JWS signed payload against Apple's JWKS (fetch from `https://appleid.apple.com/auth/keys`).
  - `verifyGooglePlayWebhook(request)` — verify OIDC token from Google Pub/Sub.

### 4.5 — Subscription routes

- [ ] **Create `src/routes/subscriptions.ts`**:
  - `GET /v1/me/subscription` (behind `requireAuth`) — `subscriptionService.getSubscription()`. Return `200` or `404` if no subscription.
  - `GET /v1/plans` (public) — query `plans` table WHERE `is_active = 1` ORDER BY `sort_order`. Return `200`.

- [ ] **Create `src/routes/webhooks.ts`**:
  - `POST /v1/webhooks/subscriptions/:source` — validate `source` is `revenuecat|apple|google`. Verify webhook signature. Enqueue payload to `WEBHOOK_QUEUE`. Return `200` immediately.

- [ ] **Create `src/routes/admin/plans.ts`** (behind admin auth):
  - `POST /v1/admin/plans` — create or update a plan.
  - `GET /v1/admin/plans` — list all plans.

### 4.6 — Queue consumer

- [ ] **Update `src/index.ts`** — implement the `queue` handler:
  ```typescript
  async queue(batch: MessageBatch<any>, env: Env) {
    for (const message of batch.messages) {
      await subscriptionService.processWebhookEvent(env, message.body.source, message.body.payload);
      message.ack();
    }
  }
  ```

### 4.7 — Cron triggers

- [ ] **Update `src/index.ts`** — implement the `scheduled` handler:
  ```typescript
  async scheduled(event: ScheduledEvent, env: Env) {
    // Stale session cleanup
    await sessionRepository.revokeExpired(env.DB);
    // Subscription reconciliation
    await subscriptionService.reconcile(env);
    // Audit log retention
    await auditRepository.purgeOlderThan(env.DB, oneYearAgo);
    // Soft-deleted user PII redaction after grace period
    await userRepository.redactDeletedBefore(env.DB, thirtyDaysAgo);
  }
  ```

### 4.8 — Subscription tests

- [ ] **Create `test/services/subscription-service.test.ts`**:
  - Webhook event stored and processed correctly.
  - Duplicate event (same `source_event_id`) is skipped.
  - All status transitions tested: `trialing→active`, `active→canceled`, `active→grace_period`, `grace_period→expired`, `active→on_hold`, `on_hold→active`, `active→paused`.
  - `getSubscription` returns correct app-facing shape.

- [ ] **Create `test/services/webhook-verification.test.ts`**:
  - RevenueCat: valid token accepted, invalid rejected.
  - (Apple and Google verification tested with mocked JWKS/OIDC.)

- [ ] **Create `test/routes/subscriptions.test.ts`**:
  - `GET /v1/me/subscription` returns subscription for authenticated user.
  - `GET /v1/plans` returns active plans.
  - Webhook endpoint enqueues message and returns `200`.
  - Webhook with invalid signature returns `401`.

### Phase 4 — Verification

- [ ] Webhook payloads are stored in `subscription_events`.
- [ ] Duplicate webhooks are idempotent.
- [ ] Subscription state appears in `GET /v1/me/subscription`.
- [ ] Cron trigger runs cleanup jobs.
- [ ] All tests pass.

---

## Phase 5: Production Guest Restrictions

### 5.1 — Config-driven guest policy

- [ ] **Update `src/schemas/config-v1.json`** — add detailed guest-mode restriction fields to the `auth.guestMode` object: `maxLocalFiles`, `maxLocalFolders`, `transcriptionLimitMinutes`, `searchEnabled`, etc. All optional (additive, backward-compatible within schema v1).

### 5.2 — Backend enforcement (if applicable)

- [ ] **Create `src/middleware/guest-restrictions.ts`** — placeholder middleware for future server-side enforcement of guest quotas. For now, enforcement is app-side only since guest mode has no backend session.

### 5.3 — Flutter app changes (documented here, implemented in drosy repo)

- [ ] In the Flutter app, read `auth.guestMode` from the cached config.
- [ ] If `policy` is not `unrestricted-development`, apply configured limits.
- [ ] Development builds always use `unrestricted-development` regardless of remote config.

### Phase 5 — Verification

- [ ] Config with guest restrictions can be published and fetched.
- [ ] Development builds ignore restrictions.
- [ ] Production builds (when built) respect restrictions from config.

---

## Phase 6: Remove Transitional Dependencies

### 6.1 — Flutter app cleanup (documented here, implemented in drosy repo)

- [ ] Remove `supabase_flutter` dependency from `pubspec.yaml`.
- [ ] Remove `lib/core/config/supabase_config.dart`.
- [ ] Remove `--dart-define=SUPABASE_URL` and `--dart-define=SUPABASE_ANON_KEY` from all build scripts and CI.
- [ ] Remove or replace `lib/data/repositories/auth_repository_impl.dart` (Supabase-specific implementation) with a Drosy backend implementation.
- [ ] Update `lib/presentation/providers/cloud_account_provider.dart` and `lib/presentation/providers/sync_providers.dart` to use the Drosy backend provider-token endpoint or a new backend-managed integration.

### 6.2 — Remove transitional backend endpoint

- [ ] **Delete `src/routes/provider-tokens.ts`** once cloud-provider integrations are backend-managed.
- [ ] **Update `src/index.ts`** — remove the route mount.

### 6.3 — Freeze public API contract

- [ ] Document all public API routes, request/response shapes, and versioning rules in `docs/api/v1.md`.
- [ ] Add API versioning policy: v1 routes remain stable. Breaking changes require `/v2/`.

### Phase 6 — Verification

- [ ] Flutter app builds without Supabase defines.
- [ ] All auth flows use the Drosy backend exclusively.
- [ ] The only embedded remote URL in the app is the Drosy backend base URL.
- [ ] All tests pass.

---

## Cross-Cutting: Admin Endpoints for Users

### Admin user management routes

- [ ] **Create `src/routes/admin/users.ts`** (behind admin auth):
  - `GET /v1/admin/users/:userId` — look up user by ID. Return profile, identities, devices, subscription.
  - `DELETE /v1/admin/users/:userId/sessions` — `sessionRepository.revokeAllForUser()`. Return `204`.

---

## Cross-Cutting: Audit Repository

- [ ] **Create `src/repositories/audit-repository.ts`** — D1 queries:
  - `log(db, { actorType, actorId, action, targetType, targetId, detailsJson })` — INSERT into `audit_log`.
  - `findByTarget(db, targetType, targetId, { limit, offset })` — paginated lookup.
  - `purgeOlderThan(db, cutoffDate)` — DELETE WHERE `created_at < cutoffDate`.

---

## Deployment Checklist (per environment)

### First deploy to `dev`

- [ ] Create D1 database: `wrangler d1 create drosy --env dev`.
- [ ] Update `wrangler.toml` with the D1 database ID.
- [ ] Create KV namespace: `wrangler kv:namespace create CONFIG_KV --env dev`.
- [ ] Update `wrangler.toml` with the KV namespace ID.
- [ ] Create Queue: `wrangler queues create subscription-webhooks --env dev`.
- [ ] Set secrets:
  ```
  wrangler secret put TOKEN_SIGNING_WRAPPING_KEY --env dev
  wrangler secret put PROVIDER_TOKEN_ENCRYPTION_KEY --env dev
  wrangler secret put GOOGLE_CLIENT_ID --env dev
  wrangler secret put GOOGLE_CLIENT_SECRET --env dev
  wrangler secret put MICROSOFT_CLIENT_ID --env dev
  wrangler secret put MICROSOFT_CLIENT_SECRET --env dev
  wrangler secret put APPLE_CLIENT_ID --env dev
  wrangler secret put APPLE_TEAM_ID --env dev
  wrangler secret put APPLE_KEY_ID --env dev
  wrangler secret put APPLE_PRIVATE_KEY --env dev
  wrangler secret put REVENUECAT_WEBHOOK_SECRET --env dev
  ```
- [ ] Set Worker vars for Supabase admin auth verification: `SUPABASE_PROJECT_URL`, `SUPABASE_JWT_AUDIENCE`.
- [ ] Run migrations: `npm run db:migrate:dev`.
- [ ] Deploy Worker: `npm run deploy:dev`.
- [ ] Run signing key bootstrap script.
- [ ] Verify `GET /healthz` returns `200`.
- [ ] Configure Cloudflare Pages env vars for the admin UI: `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and the backend base URL.
- [ ] Mark the intended Supabase users as admins in auth metadata before testing the admin UI.
- [ ] Deploy admin UI: `cd admin && npm run build` then deploy via Cloudflare Pages dashboard or `wrangler pages deploy`.

### First deploy to `production`

- [ ] Repeat all steps from dev deploy with `--env production`.
- [ ] Configure custom domain for Worker (e.g., `api.drosy.app`).
- [ ] Configure custom domain for admin Pages (e.g., `admin.drosy.app`).
- [ ] Update CORS config to allow `https://admin.drosy.app`.
- [ ] Verify rate limiting rules are active.

---

## File Summary

Total new files to create (excluding test files):

| Path | Phase | Purpose |
|------|-------|---------|
| `package.json` | 0 | Node project config |
| `tsconfig.json` | 0 | TypeScript config |
| `wrangler.toml` | 0 | Cloudflare Workers config |
| `vitest.config.ts` | 0 | Test runner config |
| `src/index.ts` | 0 | App entry point |
| `src/env.ts` | 0 | Env type bindings |
| `src/utils/id.ts` | 2 | ID generation |
| `src/middleware/logging.ts` | 0 | Request logging |
| `src/middleware/errors.ts` | 0 | Error handling |
| `src/middleware/validation.ts` | 0 | Zod request validation |
| `src/middleware/auth.ts` | 0 | Supabase admin auth + Drosy JWT auth |
| `src/middleware/cors.ts` | 0 | CORS policy |
| `src/middleware/rate-limit.ts` | 0 | Rate limit constants |
| `src/routes/health.ts` | 0 | Health check |
| `src/routes/config.ts` | 1 | Public config endpoint |
| `src/routes/auth.ts` | 2–3 | Auth endpoints |
| `src/routes/me.ts` | 2–3 | Account + identity endpoints |
| `src/routes/devices.ts` | 2 | Device management |
| `src/routes/subscriptions.ts` | 4 | Subscription endpoints |
| `src/routes/webhooks.ts` | 4 | Webhook receivers |
| `src/routes/provider-tokens.ts` | 3 | Transitional token endpoint |
| `src/routes/admin/config.ts` | 1 | Admin config CRUD |
| `src/routes/admin/plans.ts` | 4 | Admin plan CRUD |
| `src/routes/admin/users.ts` | 2 | Admin user lookup |
| `src/services/config-service.ts` | 1 | Config business logic |
| `src/services/config-resolution.ts` | 1 | KV key + cache helpers |
| `src/services/auth-service.ts` | 3 | OAuth flow logic |
| `src/services/session-service.ts` | 2 | Session issuance + rotation |
| `src/services/account-service.ts` | 2 | Profile + account deletion |
| `src/services/identity-service.ts` | 3 | Identity link/unlink |
| `src/services/subscription-service.ts` | 4 | Subscription normalization |
| `src/services/webhook-verification.ts` | 4 | Webhook signature checks |
| `src/services/providers/google.ts` | 3 | Google OAuth config |
| `src/services/providers/microsoft.ts` | 3 | Microsoft OAuth config |
| `src/services/providers/apple.ts` | 3 | Apple Sign-In config |
| `src/repositories/config-repository.ts` | 1 | Config D1 queries |
| `src/repositories/user-repository.ts` | 2 | User D1 queries |
| `src/repositories/session-repository.ts` | 2 | Session D1 queries |
| `src/repositories/device-repository.ts` | 2 | Device D1 queries |
| `src/repositories/subscription-repository.ts` | 4 | Subscription D1 queries |
| `src/repositories/audit-repository.ts` | 2 | Audit log D1 queries |
| `src/db/migrations/0001_initial_schema.sql` | 0 | All tables |
| `src/db/migrations/0002_seed_plans.sql` | 0 | Default plan seed |
| `src/schemas/config-v1.json` | 1 | Config JSON Schema |
| `src/schemas/config.ts` | 1 | Config Zod schemas |
| `src/schemas/auth.ts` | 2 | Auth Zod schemas |
| `src/schemas/subscription.ts` | 4 | Subscription Zod schemas |
| `src/crypto/signing.ts` | 2 | JWT signing + key management |
| `src/crypto/encryption.ts` | 2 | AES-256-GCM encrypt/decrypt |
| `src/scripts/bootstrap-signing-key.ts` | 2 | One-time key setup |
| `admin/package.json` | 1 | Admin UI project config |
| `admin/astro.config.ts` | 1 | Astro config |
| `admin/tsconfig.json` | 1 | TypeScript config |
| `admin/src/layouts/AdminLayout.astro` | 1 | Base layout |
| `admin/src/lib/supabase-client.ts` | 1 | Browser Supabase client |
| `admin/src/lib/api-client.ts` | 1 | Backend API client |
| `admin/src/components/auth/AdminGate.tsx` | 1 | Admin auth gate |
| `admin/src/components/config/ConfigEditor.tsx` | 1 | JSON editor + validation |
| `admin/src/components/config/ConfigHistory.tsx` | 1 | Config version list |
| `admin/src/components/config/ConfigDiff.tsx` | 1 | JSON diff viewer |
| `admin/src/pages/index.astro` | 1 | Dashboard |
| `admin/src/pages/config/index.astro` | 1 | Config management |
| `admin/src/pages/config/[id].astro` | 1 | Config detail/diff |
