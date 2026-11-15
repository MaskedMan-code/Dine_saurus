# V3.1 deployment and operational gates

Read-only inspection on 15 November 2026 confirms all three V3.1 migrations are recorded in the
existing project and `pilot-admin` version 3 is active. Gateway JWT verification is enabled.
This source synchronization brings GitHub into agreement with that deployment.

| Local migration | Recorded deployed version |
| --- | --- |
| `20261110170915_v31_trusted_onboarding.sql` | `20261110182755` |
| `20261110170918_v31_billing_kot.sql` | `20261110182808` |
| `20261110174122_v31_operations.sql` | `20261110182820` |

The deployed Edge bundle has SHA-256
`468c49317273da0650cd8e2fd6281e35c9759e5964834f1b88fe521740941a9c`.
The downloaded handler and entry point are synchronized with version 3. The completion RPC
retains its service-only grant and original-password fingerprint, expiry and lock checks.

The existing project already has these migrations and the current Edge Function. Keep that
deployment during source review. Compare the [recorded history mapping](V3_1_DATABASE_MIGRATIONS.md)
when preparing a separate environment or a later release.

## Environments

Browser values remain in `.env.local` (ignored): `VITE_SUPABASE_URL`, one of
`VITE_SUPABASE_PUBLISHABLE_KEY` / `VITE_SUPABASE_ANON_KEY`, optional restricted
`VITE_GEOAPIFY_API_KEY`, and development-only `VITE_DEBUG_LIFECYCLE`. Never put secrets in VITE
variables. Production diagnostics should remain disabled.

The Edge Function needs server-only `SUPABASE_URL`, `SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` (normally injected by Supabase), plus `PILOT_ALLOWED_ORIGINS`, a
comma-separated exact list of approved frontend origins. The entry point also includes exact
`http://localhost:3000` support. Allowlist matching uses complete origins, including scheme and
port. The function validates user JWTs and authoritative actor permissions.
Keep JWT verification enabled in the deployment gateway. No SMTP, SMS or payment-provider
credential is required: delivery is manual, and payments are offline records.

## Preparing a separate staging environment

1. Create/obtain an approved isolated project or sanitized clone. Back up schema, grants,
   policies, Auth configuration and relevant data through the approved process. Confirm restore
   access and retention. Do not copy customer/credential data into source fixtures.
2. Inspect that target's schema and migration history against the recorded mapping. Apply the
   reviewed migration chain only where it is absent. Confirm RPC discovery and grants.
3. Type-check with the committed Deno config/lock. After authorization to deploy to the staging
   target, use the installed CLI's supported command (inspect `--help` if upgrading):

   ```powershell
   npx supabase functions deploy pilot-admin --project-ref <STAGING_REF> --use-api --import-map supabase/functions/pilot-admin/deno.json
   ```

   Configure `PILOT_ALLOWED_ORIGINS` through the trusted secret-management process. Do not pass
   service keys/passwords in shell history or commit env files. Do not use `--prune` or disable
   JWT verification as a shortcut.
4. Bootstrap a verified platform administrator through the trusted database process. Exercise
   [onboarding](V3_1_RESTAURANT_ONBOARDING.md), all managed [test gates](V3_1_TESTING.md), the
   [restaurant demo](V3_1_RESTAURANT_DEMO.md), advisors and financial reconciliation.
5. Review leaked-password protection, MFA for privileged operators, JWT lifetimes, CSP/security
   headers, TLS, API/WAF abuse limits, log redaction and alerts. Do not remove public QR RPCs
   merely to eliminate advisor warnings. Define incident ownership and support escalation.

## Version 3 activation and recovery

The request bearer is verified by Auth and the existing SQL gate checks eligibility. Current
password verification returns a fresh authenticated session token. Global revocation uses this
fresh token before an Auth password update occurs. SQL completion then checks the fingerprint
and releases `must_change`. This ordering avoids the earlier `session_not_found` activation loop.

For accounts whose password already changed while the gate stayed active, the currently working
password can fill all three password fields. Recovery repeats verification and global revocation
and requests SQL completion. The SQL fingerprint check rejects the original temporary credential.
See the [operator recovery procedure](V3_1_RESTAURANT_ONBOARDING.md#recovery-after-an-interrupted-activation).

## Production approval and rollback

Only after explicit approval and staging/legal/physical-device acceptance, coordinate compatible
frontend, SQL and Edge releases. The new staff gate fails closed if its SQL is absent; deploy
database/backend prerequisites before exposing V3.1 staff pages. QR browsing retains the public
contract. Smoke-test grants, real order retries, KDS, bill/payment/receipt/KOT, account suspension
and cross-tenant denial. Do not activate a payment gateway or SaaS provider checkout.

Use the reviewed rollback/forward-fix procedure in [DATABASE_MIGRATIONS](V3_1_DATABASE_MIGRATIONS.md).
Backups must cover financial/audit rows and Auth configuration; exercise restoration in isolation
before launch. Monitor RPC error rates/timeouts, unconfirmed provisioning, pending orders,
Realtime disconnects, payment retries, cash variances and advisor changes without recording
passwords, diner contact fields or tracking capabilities. Automatic monitoring/alert delivery and
automated privacy retention remain operational work, not deployed services in this repository.
