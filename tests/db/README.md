# Isolated database test (no secrets, no server)

Install independently: `npm ci --include=dev --prefix tests/db`.
Run from repository root: `node tests/db/integration.mjs`.

PGlite 0.6.3 runs PostgreSQL WASM in memory. No database URLs, credentials, user rows, mail requests, Docker or hosted Supabase are used. `schema-export.json` preserves the supplied first schema report. `function-export.json` preserves the supplied second report's actual function definitions, Auth trigger, and profiles metadata. Application dependencies are unchanged.

The test restores the actual is_admin_user(uid uuid) and handle_new_user() definitions and AFTER INSERT auth.users trigger, and the supplied profiles structure/RLS. It checks that a changed same-name body, disabled trigger, and unrelated callable SECURITY DEFINER each abort migration. No legitimate signup function is deleted or disabled to bypass the gate. The disabled trigger is an adversarial fixture restored before successful migration.

It executes visibility + logging migrations and visibility rerun; preserves an existing profiles row; inserts Auth users as a non-owner test role with no direct signup-function EXECUTE privilege, proving the existing trigger still populates profiles after hardening. It checks fixed search_path, removed browser EXECUTE, both legacy is_admin branches, all four visibility classes, admin/inactive/member boundaries, self-escalation and creator forgery denial, forbidden visibility changes, TRUNCATE denial, browser log-write/RPC denial, server actor/snapshot checks, one-time finalization, admin-only log reading and anonymous schedule denial.

Limitations: auth.uid is a session-setting mock; auth.users includes only supplied columns plus a synthetic PK. The Auth-like role is synthetic, not hosted supabase_auth_admin. This does not verify Supabase Auth signup APIs, gateway JWT validation, PostgREST, hosted role inheritance, Data API exposure, actual mail delivery, or deployment credentials. Approved real membership SQL is statically tested, not applied to synthetic accounts. Run hosted smoke tests from the Japanese rollout document before release.

## Live signup gate regression (2026-12-17)

`signup-live-metadata.json` contains only the supplied function metadata and exact CSV-decoded body (embedded CRLF retained), not personal records. The body exactly matches the reviewed SQL literal after the documented normalization. PostgreSQL computes the supplied normalized SHA-256 `44c72a6cd883c51a85197548195ebd93c174d6dcbf30f14f8fb84a9fc00918b2`. The previous `9fbf54c8...` digest is reproducibly the trimmed body **without** CRLF normalization. The old gate passes with LF SQL text but rejects the same reviewed function with CRLF SQL text: the expected dollar-quoted literal kept CRLF while prosrc was normalized to LF. This reproduces a sufficient cause; the live SQL-editor input bytes were not captured.

The corrected gate allows the reviewed normalized digest, while keeping signature, language, SECURITY DEFINER, configuration and trigger-binding checks. Tests exercise LF/CRLF gate input, the full CRLF migration and rerun, plus rejection of an altered admin email condition, unsafe search_path and SECURITY INVOKER.

Recovery: if the SQL session is in an aborted transaction, execute `ROLLBACK;` first. Then rerun the **entire updated** `supabase/schedule-visibility.sql` (BEGIN through COMMIT), not only the gate or a mid-file fragment. No live database was changed by these tests.
