# Isolated database test (no secrets, no server)

Install independently from the application: `npm ci --include=dev --prefix tests/db`.
Run from repository root: `node tests/db/integration.mjs`.

PGlite 0.6.3 runs actual PostgreSQL in WASM memory. No database URLs, project credentials, user data, mail requests, Docker or live Supabase are used. `schema-export.json` is the supplied schema-only CSV converted to JSON, including columns/constraints/policies/grants. Production app dependencies are unchanged.

The fixture reconstructs exported tables and privileges. Deliberate limitations:
- auth.uid is a session-setting mock; auth.users contains only the exported columns plus a synthetic primary key.
- Existing is_admin_user/handle_new_user bodies were NOT supplied. Their placeholders are explicitly synthetic, not assumed actual behavior.
- profiles has grants but no exported structure: a grants-only stub is left untouched.
- First the real-shape unknown SECURITY DEFINER gate must reject and roll back. Only then is the synthetic signup placeholder removed **in memory** to test the rest. Never remove a production function to bypass review.
- This does not test Supabase Auth, signup triggers, gateway JWT validation, PostgREST, remote role inheritance, Data API exposure, or mail delivery.

Checks execute visibility + logging migrations and visibility re-run; all four visibility classes; admin/inactive/ordinary memberships; self-escalation, creator forgery and unauthorized visibility update; TRUNCATE and browser log insertion denial; both RPCs denied to browser roles; server logging plus actor/snapshot checks; one-time outcome finalization; admin-only log access; anonymous schedule denial.

The approved membership SQL retains separate static validation; it is not applied to the synthetic users. The unknown real signup function remains a deployment blocker despite passing these isolated checks.
