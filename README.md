# drosy-backend

Backend for the Drosy app.

Phase 2 auth semantics:

- Access tokens are signed JWTs with a 15 minute lifetime.
- Refresh tokens are opaque and rotated on every refresh.
- Logout, device deauthorization, and account deletion revoke refresh tokens immediately.
- Already-issued access tokens remain valid until expiry.
