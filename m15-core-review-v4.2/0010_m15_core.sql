-- ============================================================================
-- 0010_m15_core.sql — M1.5 CORE (PROPOSED, FOR REVIEW ONLY) — VERSION 4.1 (security-correction round: D-V4-01 registry + review findings)
-- ============================================================================
-- Purpose: the security core of M1.5 — role separation, trusted session
-- context, RLS on the four unprotected tables, safe Bootstrap, audit
-- identity enforcement, and approved-document protection (M0 §9.3 loop 4,
-- M0 §9.4, plan §4.5/§4.6/§4.8/§4.9, M0 adoption 2026-12-01).
--
-- STATUS: proposal only. This file is NOT in the repository, has NOT been
-- applied to any database, and must NOT be applied before the user's
-- independent approval to create it in the repo and apply it.
--
-- VERSION 2.0 (2026-12-01): correction round on the v1 review package
-- (v1: 0010_m15_core.sql 943 lines, SHA-256 55a47a41...). v1 is preserved
-- untouched; this file corrects six findings, all with new acceptance
-- tests (M15-T25..T35) and a strengthened Section L:
--   (1) Session pinning: lock_active_membership() now locks the SESSION
--       row FOR SHARE first (before the membership row), so
--       set_session_company() / revoke_* cannot change the session
--       mid-transaction. Lock order is defined explicitly.
--   (2) Bootstrap on a NOBYPASSRLS owner: bootstrap_claims now carries
--       creator_user_id; the seed trigger binds the claim to the verified
--       creator and asserts the binding before writing the company.create
--       audit row. Full create_company() on a NOBYPASSRLS owner is now
--       tested end-to-end (v1 T21 never called it there). The owner
--       exemption in audit_insert_check is KEPT deliberately: backup.mjs
--       restore inserts audit rows as the owner (only the seed trigger is
--       disabled during restore), so gating owner inserts on a live claim
--       would break restore. The owner is trusted operationally (risk
--       R-07); the gate that matters is that no application role can
--       forge company.create, which the claim check enforces.
--   (3) mq_ops narrowed: audit_log_ops_select now returns SYSTEM events
--       only (NULL company AND NULL actor AND action in the named list).
--   (4) request_hash is now a canonical JSONB digest (no '|' join).
--   (5) Section L now verifies ALL six role attributes for mq_app /
--       mq_server / mq_ops, the exact membership matrix (ADMIN / INHERIT
--       / SET options), no extra memberships, pre-existing poisoned roles
--       (checked early in Section A), and EXECUTE grants on the new
--       functions. The DB owner is explicitly NOT asserted (Neon
--       neondb_owner legitimately has BYPASSRLS + CREATEROLE). Members of
--       mq_server / mq_ops are pinned to the applying owner's automatic
--       creator membership (ADMIN OPTION only) — PostgreSQL grants it
--       automatically when a non-superuser CREATEROLE role creates a role;
--       see Section A. This was found by the strengthened check itself on
--       its first run (a NOBYPASSRLS owner cluster failed Section L until
--       the carve-out was added); the check still fails on any other
--       member or option combination. Section A pre-flight membership
--       checks likewise accept the expected post-0010 state, because
--       roles are cluster-scoped: T35 (a second database in the same
--       cluster) failed pre-flight until that was fixed. Section L also
--       asserts mq_ops holds EXECUTE on no non-extension function; the
--       seven trigger functions are revoked from PUBLIC in Section K
--       (trigger firing needs no EXECUTE privilege — verified by probe
--       2026-12-01; pgcrypto extension functions stay PUBLIC-executable).
--   (6) The acceptance test file is portable (no developer-machine paths).
-- No approved M0 v3.1 design decision is changed by this version.
--
-- VERSION 3.0 (2026-12-01): final integrated round — closes every
-- remaining v2 limit in ONE package (no successive rounds per point):
--   (1) Backup/restore companion fix (scripts/backup.mjs, format
--       moqawel-backup-2 — outside this file, committed to the test
--       branch): session_issuer_keys is now REALLY excluded from backups
--       (v2 §B claimed it while backup.mjs copied it verbatim — T35
--       proved the opposite). On restore the key is regenerated in-DB
--       (gen_random_bytes) and every pre-restore session is revoked;
--       allowed_transitions is a reference/seeded table on restore; an
--       old-format backup containing the key file is refused fail-closed.
--       The §B comment below is corrected to state this enforcement.
--   (2) Server integration IMPLEMENTED (test branch, not this file):
--       tenantTx / serverTx helpers, session() via get_session_by_hash,
--       login/logout/switch via the five session functions, POST
--       /api/companies via create_company only + mandatory
--       Idempotency-Key, roles inside tenant transactions, DATABASE_URL =
--       mq_server, MIGRATION_DATABASE_URL owner-only, pool.on('error'),
--       hosted-check-lib.mjs session-based probe, and the 7 existing
--       test files moved to the session pattern (they are now
--       0010-dependent by design). HTTP tests are added (v2 had none).
--   (3) Two user functions v2 left without any mq_server path:
--       register_user() (signup) and change_user_password() (password
--       change) — both SECURITY DEFINER, EXECUTE to mq_server only,
--       session_user-guarded; hashing stays server-side (scrypt).
--       /api/me self-heal write is DROPPED (verified_company_id()
--       already returns NULL for a stale/suspended membership — no new
--       privileged write path is created for a convenience).
--   (4) get_session_by_hash() gains the session_user guard its five
--       sibling functions already had (v2 comment claimed it for all
--       six; the code had it for five).
--   (5) revoke_other_sessions() now locks deterministically: a plain
--       SELECT ... ORDER BY id FOR UPDATE locks the target rows first,
--       then array_agg collects exactly those locked ids (FOR UPDATE is
--       not allowed on an aggregate — the first v3 draft failed at
--       runtime with 0A000 and was corrected to this two-step form).
--       v2's ORDER BY inside an IN subquery did NOT guarantee
--       lock-acquisition order.
--   (6) Lock comment corrected: a switch attempted from INSIDE the
--       tenant transaction itself SUCCEEDS by lock upgrade (a transaction
--       never blocks itself) — v2's comment claimed it waits then fails
--       55P03. Prevention is server-side only (the server never calls
--       set_session_company() inside tenantTx); acceptance test T40
--       records the actual behaviour.
--   (7) Section L now also asserts the audit_log_ops_select SHAPE
--       (system-only), not just the policy count — a future widening to
--       USING (true) would otherwise pass silently.
--   (8) allowed_transitions restore handling documented in §H; §B/§L
--       note that the key-version-1 assertion constrains apply-time
--       only, not restore-time regeneration.
--   (9) audit_insert_check: the company.create claim check is now a
--       NESTED IF, not one AND expression. In a single AND expression
--       PostgreSQL may evaluate the bootstrap_claims EXISTS sublink
--       eagerly — notably once PL/pgSQL switches to a generic plan after
--       ~5 executions per backend — and mq_app/mq_server hold no SELECT
--       on bootstrap_claims, so every later audit insert failed 42501
--       on a long-lived server. The nested IF makes the claim query a
--       separate statement that runs only for company.create (written
--       only by the owner seed trigger, where the permission exists).
--       Acceptance test T43 executes 6+ audit inserts on one backend
--       and proves the 6th still succeeds.
--   (10) list_my_companies(): a SECURITY DEFINER function (mq_server
--       only) listing ALL of the verified session user's companies.
--       Needed because the memberships RLS policy exposes only the
--       verified ACTIVE company to mq_server, so GET /api/me could not
--       list a user's other companies for the company picker. The
--       function binds every row to verified_user_id(), so it can never
--       list another user's companies.
--   (11) Section L also asserts the new functions' EXECUTE grants.
--   (12) L3 negative check extended to ALL mq_server-only functions for
--       mq_app (create_session, revoke_session_by_hash,
--       revoke_other_sessions, set_session_company were missing): the
--       "exact grants" claim is now exhaustive, not a spot check. The
--       M-5 backup test also learned the same lesson the hard way:
--       verified_session() is EXECUTE-revoked for every application role
--       by design (internal only) — the proof check goes through
--       verified_user_id(), never a direct verified_session() call.
--
-- VERSION 4.0 (2026-12-01): final verification & closure round (v4).
-- v3 is preserved untouched; this file changes ONE behaviour and nothing
-- else (diff v3 -> v4 is exactly the items below):
--   (1) D-V4-01 — locked-transaction guard (closes v3 §12.5 / T40's
--       documented limit). v3 item (6) above recorded that a switch
--       attempted from INSIDE a tenant transaction SUCCEEDS by lock
--       upgrade, with prevention "server-side only". That is now closed
--       at the DATABASE layer: lock_active_membership() arms a
--       transaction-local flag (app.m15_locked_txn = '1', SET LOCAL —
--       dies with COMMIT/ROLLBACK, invisible to other connections), and
--       set_session_company() / revoke_session_by_hash() /
--       revoke_other_sessions() refuse with 42501 while it is set on
--       their connection. A switch/revoke from ANOTHER connection still
--       blocks on the session row lock and applies after the transaction
--       ends (unchanged). No legitimate in-transaction caller exists:
--       the server's switch/logout/change-password paths all run
--       outside tenant/locked transactions (verified by grep on the
--       test branch), and change-password's revoke_other_sessions runs
--       inside serverTx, which never locks. Acceptance test T40 is
--       rewritten to assert the new refusal, and new test T44 covers
--       the revoke paths and the flag's transaction-locality. T25's
--       boundary part is updated too (the v3 in-transaction switch that
--       succeeded by lock upgrade is now refused). Section L
--       gains a self-check that all four functions carry the guard.
--       Rejected alternative: a server-side flag on the pooled client
--       (rejected — pool.query switch paths bypass any per-client flag,
--       and a future route could forget it; the DB is the only airtight
--       Rejected alternative 2: SET LOCAL ROLE mq_app inside
--       serverTxLocked (rejected — member add/update and audit reads in
--       serverTxLocked need mq_server grants; changing the role would
--       break them).
--
-- VERSION 4.1 (2026-12-01): security-correction round. v4 is preserved
-- untouched; this file changes the items below and nothing else.
--   (1) D-V4-01 REWORKED — the locked-transaction guard no longer uses
--       the v4 GUC flag. The flag was bypassable: set_config is
--       executable by PUBLIC, so mq_server (and even mq_app after SET
--       LOCAL ROLE + RESET ROLE) could clear or forge it on its own
--       connection, and no v4 test ever wrote it. The guard is now a
--       per-backend registry: lock_active_membership() creates (lazily,
--       inside the DEFINER function, so it is owned by the migration
--       owner) the temp table pg_temp.m15_locked_txn (ON COMMIT DELETE
--       ROWS) and inserts one row for the current xid; the three guarded
--       functions and a new BEFORE UPDATE OR DELETE trigger on sessions
--       refuse with the same 42501 and the same message while
--       m15_locked_txn_active(). The helper is EXECUTE-revoked from
--       PUBLIC and granted to nobody; a squatted registry (created by
--       mq_server before the lock) fails the owner check and the lock
--       fails closed with 42501 'lock registry tampered'. A savepoint
--       nuance, proved by test T57, is a PostgreSQL property, not a
--       hole: ROLLBACK TO a pre-lock savepoint removes the registry row
--       but also undoes all post-savepoint work, so no sequence keeps
--       locked work while shedding the lock. Section L replaces the v4
--       self-check with registry checks plus a NEGATIVE check that no
--       session function references the v4 GUC. Acceptance tests T45-T67
--       are adversarial (forged/cleared GUC values, squat, DISCARD,
--       savepoint sandwich, trigger bypass, cross-connection, expiry).
--       KNOWN RESIDUAL (D-V4-01-R1, proved by probe on PG 18.7): DISCARD
--       TEMP succeeds inside a transaction block and drops the registry
--       table, so a switch issued after it succeeds. DISCARD TEMP is
--       never issued by the server, so reaching it needs arbitrary-SQL
--       execution as mq_server inside a tenant transaction — a capability
--       that already defeats far more (UPDATE on memberships, SELECT on
--       users). Test T56 pins the behaviour; candidate hardenings
--       (belt-and-braces GUC + registry, or pg_locks re-derivation) are
--       recorded in the review package as an open item, not implemented
--       here.
--   (2) H1 — Bootstrap SELECT gap (review finding, High): a narrow FOR
--       SELECT bootstrap policy on company_roles ONLY lets the applying
--       owner read roles for a company with a live bootstrap claim, so
--       the seed functions' EXISTS reads work on a NOBYPASSRLS owner
--       (v4 silently seeded 42 of 83 permission rows there). Policy
--       count 21 -> 22; T06/T29 now assert exactly 83 rows.
--   (3) M1 — session_user guards strengthened (review finding): all ten
--       guards now also require the role GUC to be 'none'
--       (current_setting('role', true) <> 'none' refuses). The review
--       prescribed current_user, but a probe on 2026-12-01 proved that
--       WRONG: inside a SECURITY DEFINER function current_user is always
--       the function owner, so the prescribed form would refuse every
--       legitimate call; the role GUC is the discriminator that survives
--       DEFINER (it reads 'mq_app' after SET [LOCAL] ROLE and 'none'
--       otherwise). No legitimate caller runs guarded functions after
--       SET ROLE (the lock runs before it; session functions run as
--       mq_server). Test T68 proves the guard, not just the grant.
--   (4) M3 — 'submitted' joins the frozen set for same-status updates
--       on payment_certificates (totals can no longer be edited after
--       submit); status transitions out of submitted (reject, approve)
--       take the earlier branch and stay allowed. Test T69.
--   (5) M4 — revoke_other_sessions resolves the keeper through
--       proof-verified get_session_by_hash() (a revoked/expired keeper
--       no longer authorises revocation), and create_session() and
--       revoke_other_sessions() take the same per-user advisory xact
--       lock (class key 727271), so a login racing a revocation waits
--       instead of escaping it. Tests T70-T71.
--   (6) M6 — closed-custody zero-balance invariant moves into the
--       database: a custodies close guard (open -> closed only, at zero
--       ledger balance and zero owed), a custody_entries guard (no entry
--       into a closed custody), and an expenses guard (no status change
--       on an expense of a closed custody except approve, which is
--       balance-neutral). Test T72. Server-side checks stay in place.
--   (7) L1 — create_company re-reserves once if the conflicting request
--       row vanished between the reserve INSERT and the SELECT (its
--       transaction rolled back); v4 read fields of a NULL record and
--       crashed 500. Fixed by inspection (the race is not constructible
--       deterministically from outside); no new test.
--   (8) L2 — Section L gaps closed: FORCE RLS asserted on all 13 tenant
--       tables; trigger-function EXECUTE pinned to nobody for mq_app /
--       mq_server; allowed_transitions pinned by EXACT SET (count alone
--       would let a one-row substitution reopen F1); mq_server holds
--       DELETE nowhere.
--   (9) L3 — chat_messages.sender_id is DB-enforced (INSERT trigger
--       requiring sender_id = verified_user_id()). Test T74.
--  (10) L4 (partial) — sessions gets defence-in-depth RLS (ENABLE, no
--       FORCE, no policy): no behaviour change today (app roles hold
--       zero grants; the owner bypasses without FORCE), but a future
--       accidental grant can no longer silently open the table. The
--       companion idea (narrow TO mq_server policies on users /
--       companies / login_attempts) was NOT adopted: a USING (true)
--       policy is vacuous and any narrower predicate would duplicate
--       the server's read rules; the §L grant matrix already pins them.
--  (11) H2 (cert:pay) is IMPLEMENTED in v4.2 by Worker 2 (see §M and
--       the VERSION 4.2 Worker 2 note below): the approved M1 §4.4.3
--       separation — a distinct cert:pay permission, a paid_by column,
--       and the pay route change — is now in this file. The v4.1 open
--       decision is closed; the route change itself is the companion
--       server change on the test branch.
--  (12) Server companion change (separate step, test branch): the
--       last-owner count in PATCH /api/company/members/:id locks the
--       active owner rows FOR UPDATE before counting (M5 race), and
--       lockStep / serverTxLocked release the pooled client as
--       unhealthy when the lock fails with 'lock registry tampered'.
--
-- VERSION 4.2 (2026-12-01): R1 ROOT FIX for D-V4-01-R1 (the v4.1 residual).
-- v4.1 is preserved untouched; this file changes ONLY the locked-transaction
-- guard's foundation, and nothing else.
--   (1) D-V4-01-R1 CLOSED — the guard no longer rests on the temp-table
--       registry alone. lock_active_membership() now ALSO takes a
--       transaction-scoped advisory lock, class key 727273 (new; M4 uses
--       727271, M5 uses 727272), with a PER-TRANSACTION key:
--       pg_advisory_xact_lock(727273, hashtext('m15:lock:' ||
--       pg_current_xact_id()::text)). The guard helper
--       m15_locked_txn_active() re-derives locked state from pg_locks —
--       EXISTS (locktype='advisory' AND pid=pg_backend_pid() AND granted
--       AND classid=727273) — OR the temp-registry row, and refuses if
--       EITHER says locked. The advisory lock is held by the lock manager,
--       not by any table, GUC, or server-code discipline, so no SQL that
--       mq_server can run inside the transaction can clear it: DISCARD
--       TEMP drops the registry table but the lock survives (T56
--       rewritten); DISCARD ALL fails 25001; RESET ALL, RESET ROLE and
--       SET [LOCAL] ROLE leave it held; pg_advisory_unlock_all() and
--       pg_advisory_unlock() release session-level locks only. The
--       sessions trigger is unchanged (it calls the same helper, so it
--       now fires on the advisory layer too). The old GUC stays fully
--       inert (0 live references; the negative self-check is kept).
--       PROBE EVIDENCE (embedded-postgres, PG 18.7, probe log in the
--       review package; 48/48 probe verdicts PASS): P01 DISCARD TEMP
--       leaves the xact advisory lock held (pg_locks n=1); P02 DISCARD
--       ALL 25001, lock survives; P03 RESET ALL, P04 SET/RESET ROLE,
--       P05 unlock_all, P06 unlock(key) all leave it held; P07 ROLLBACK
--       TO a pre-lock savepoint releases it AND the registry row AND
--       the locked work (same T57 semantics as v4.1 — not a bypass);
--       P09/P01e COMMIT/ROLLBACK release it; P10 a FIXED advisory key
--       would block a second backend (try_lock false) so the key is
--       per-transaction (P19: two concurrent txns take different keys,
--       no blocking; same-txn re-take succeeds); P11 pg_locks is
--       readable by a non-superuser (own row and other backends' rows);
--       P14 a DEFINER function owned by a NOSUPERUSER NOBYPASSRLS role
--       takes the lock and sees it in pg_locks (so the guard works on
--       a Neon-style owner, not only on a superuser); P12 follow-up:
--       pg_locks.virtualtransaction tracks the CURRENT vxid for
--       SESSION-level locks too, so NO vxid filter is used — the check
--       is classid-only (a session-level class-727273 lock is therefore
--       fail-closed SEEN as locked; see residual R1-NEW below).
--   (2) REJECTED ALTERNATIVES (probe evidence, review package §2):
--       (a) a PERMANENT registry table with ON COMMIT DELETE ROWS, as
--       specified, is IMPOSSIBLE in PostgreSQL: CREATE TABLE ...
--       ON COMMIT DELETE ROWS fails 42P16 ("ON COMMIT can only be used
--       on temporary tables", P15a). Without ON COMMIT the rows survive
--       COMMIT (P15i) and a reaper would be required; the reaper's
--       liveness predicate exists (P15k: a live txn holds a
--       transactionid lock on its own xid) but a wrong cleanup would
--       fail OPEN, and the design forbids a background process — so no
--       permanent registry is built. Its privilege properties were still
--       proved (P15b–g: SELECT/INSERT/DELETE/DROP/TRUNCATE/LOCK TABLE
--       as mq_server all 42501; P15h DISCARD TEMP cannot touch it;
--       P16 mq_server has no CREATE on schema public, so it cannot be
--       squatted) — they are recorded, not used. (b) Re-deriving lock
--       state from the locked SESSION ROW is impossible without
--       blocking: granted tuple locks do not appear in pg_locks (P17:
--       zero tuple rows after FOR SHARE; the only row is the txn's own
--       transactionid lock). (c) pg_try_advisory_xact_lock as a pure
--       read is unusable: it ACQUIRES the lock when not held, which is
--       indistinguishable from already-held. (d) A belt-and-braces GUC
--       is rejected: set_config is executable by PUBLIC (v4 defect —
--       the GUC is bypassable by design, not by accident). (e) A fixed
--       advisory key is rejected (P10a: cross-backend blocking).
--   (3) NEW RESIDUAL (R1-NEW, named, not hidden): a session-level
--       advisory lock with class key 727273, deliberately taken on a
--       pooled backend, makes the guard refuse switches/revokes on that
--       backend until the session lock is released — a fail-closed
--       false positive (availability-only, one backend; a refusal, never
--       a bypass). Reaching it needs arbitrary SQL as mq_server with the
--       exact class key; no legitimate code takes a session-level 727273
--       lock (M4/M5 take xact locks under 727271/727272, which the
--       classid filter excludes — T81 proves it). A-20 (session
--       fingerprint theft) and R-07 (migration owner trusted; TRUNCATE
--       on sessions unprotected) are UNCHANGED. The guard still defends
--       the legitimate API against mistaken/confused code paths, not
--       arbitrary SQL as mq_server — which can already UPDATE memberships
--       directly (v4.1 threat model, unchanged).
--   (4) TESTS: T56 is REWRITTEN (its v4.1 expectation — DISCARD TEMP
--       bypasses — is superseded by this fix); T57 is UNCHANGED (the
--       savepoint semantics are identical for the advisory layer, P07b);
--       new adversarial tests T75–T83 (RESET/role games, registry and
--       pg_locks tamper attempts, savepoint sandwiching on the new
--       layer, second-connection timing, no leaked state on fresh and
--       reused pooled connections, advisory-layer independence and
--       classid specificity, §L advisory self-checks). No server change
--       is needed in this round (no GUC references in apps/api/src; the
--       'lock registry tampered' unhealthy-release path is unchanged).
--
-- VERSION 4.2, Worker 2 (2026-12-01): H2 cert:pay separation of duties
-- (M1 §4.4.3, user-approved 2026-11-29; the v4.1 open decision) is
-- IMPLEMENTED in this version (§M). The approved decision, restated:
-- certificate approval (cert:approve) and payment execution (cert:pay)
-- are two distinct permissions and two distinct endpoints; the pay
-- route checks cert:pay, not cert:approve; payment is the approval of
-- the certificate itself, so only an approved certificate may be paid
-- (approved -> paid; no payment of a draft/submitted/rejected
-- certificate); the payer must differ from that certificate's approver
-- (server 403, on the contracts.ts:117 pattern); every payment is
-- recorded in audit_log (cert.pay) + paid_at. What §M adds:
--   (a) the cert:pay permission in the permissions catalog
--       ('تنفيذ دفع المستخلص المعتمد'), so it can be granted to custom
--       roles through the normal role-management path (validPerms only
--       accepts catalog keys);
--   (b) the now-false cert:approve description ('اعتماد المستخلص
--       وتسجيل الدفع', 0005 — 0005 itself is untouched) is corrected
--       to 'اعتماد المستخلص' by an UPDATE guarded on the old text;
--   (c) every role that explicitly holds cert:approve at apply time
--       also gets cert:pay (the approved sentence "كل دور يملك
--       cert:approve يحصل على cert:pay في الترحيل"). On a fresh
--       database this inserts ZERO rows: no seeded role holds
--       cert:approve explicitly — owner/admin hold it through '*'
--       (0004), and '*' already implies every permission including
--       cert:pay (server hasPerm checks permission IN (perm, '*')),
--       so the T06/T29 exact count of 83 role_permissions rows per
--       company is unchanged. A custom role granted cert:approve after
--       the migration does NOT auto-gain cert:pay — that is runtime
--       role management, and granting it is a separate company:manage
--       decision;
--   (d) a nullable paid_by column on payment_certificates (FK to
--       users, no backfill: pre-existing paid rows keep paid_by NULL —
--       no history is invented), following the existing approved_by /
--       submitted_by column pattern;
--   (e) two CHECKs: paid_by <> approved_by (the separation of duties
--       at the database level — v4.1 §7 noted the trigger could not
--       check this because the payer was never stored), and
--       status='paid' requires paid_by NOT NULL (a paid certificate
--       without a recorded payer is no longer representable — this is
--       the exact v4.1 gap: "recorded with a timestamp but no payer").
--       The transition trigger is unchanged: pay still moves
--       approved -> paid, and the CHECKs evaluate on the new row in
--       the same statement, so the server's single UPDATE (status,
--       paid_at, paid_by together) satisfies both.
--   REJECTED ALTERNATIVES: (a) a trigger duplicating the server 403 —
--       rejected: the two CHECKs plus the server check are sufficient,
--       and a trigger would duplicate the payer≠approver logic in a
--       second place. (b) paid_by NOT NULL — rejected: it would fail
--       on pre-existing paid rows and force a backfill inventing
--       history. (c) A DB-level payer≠approver rule WITHOUT the column
--       — impossible: the payer is not stored anywhere on the row.
--   No new certificate states, no payment workflow, no payment cycle,
--   no accounting entries, no tax treatment — the actual payment cycle
--   and its operational/accounting details stay in M1. No approved
--   M0 v3.1 design decision is changed by this version.
-- No approved M0 v3.1 design decision is changed by this version.
-- D-25 / D-27 / D-28 and accounts 1111 / 1106 stay pending specialist
-- verification and are NOT used anywhere in this file.
--
-- Numbering: this migration is 0010, so the M1 migrations documented as
-- 0010-0015 shift by +1 (0011-0016). That is a numbering-only impact on M1
-- documents; no M1 document is changed by this file.
--
-- Prerequisites (applying role):
--   * PostgreSQL 16+ (Neon is PG 18). WITH SET TRUE needs PG 16+.
--   * Applied as the database owner (the role that ran 0001-0009).
--   * The owner SHOULD have BYPASSRLS (Neon neondb_owner does, verified
--     live 2026-12-01). On a host whose owner lacks BYPASSRLS, owner-path
--     inserts into FORCE-RLS tables are policy-constrained; the bootstrap
--     claim mechanism covers role seeding, but a restore of role rows then
--     needs a BYPASSRLS role. See the review package, risk R-06.
--   * A full backup (scripts/backup.mjs) MUST be taken before applying.
--
-- What this migration does NOT do:
--   * No change to migrations 0001-0009 (they are untouched).
--   * No accounting migration: no 1109 / 1110 / 2109 / 1111 / 1106, no
--     financial_documents table, no reversal tables (M1 0011 scope).
--   * No server code change (the companion server change is a separate
--     step; see the review package, §8). Applying this file alone breaks
--     the CURRENT server's tenant reads/writes (fail-closed): the old
--     server sets app.company_id, which no policy reads any more. Apply
--     the migration and deploy the companion server change as one
--     coordinated step on the test service.
--   * No passwords are set here. mq_server / mq_ops passwords are set
--     out-of-band by the operator (see the review package, §8).
--   * No new states are added to any document lifecycle (M0 §15.3 items
--     6-7: the extra states stay proposals; this file enforces only the
--     states that exist in the database today).
--
-- Rollback: restore the pre-migration backup into a freshly recreated
-- database and re-apply 0001-0009 (see the review package, §9). There is
-- no down-migration: a failed apply rolls back cleanly because migrate.mjs
-- runs this whole file in a single transaction.
-- ============================================================================

-- ============================================================================
-- A. Roles: mq_server (application), mq_ops (operator), mq_app hardening.
-- ============================================================================
-- PRE-FLIGHT (v2): fail loudly BEFORE creating or changing anything if the
-- environment already holds an incompatible permission state. A
-- pre-existing role bearing a required name with excess privileges (e.g. a
-- leftover mq_server with SUPERUSER or BYPASSRLS) must never be silently
-- adopted: the migration cannot remove SUPERUSER / BYPASSRLS / CREATEDB /
-- CREATEROLE without superuser rights, so continuing would install a
-- least-privilege design on top of an over-privileged role. Likewise any
-- unexpected membership involving these three roles is rejected here.
-- Memberships are CLUSTER-scoped (pg_auth_members is shared by every
-- database in the cluster) while this migration runs per database, so the
-- pre-flight must accept the expected POST-0010 state, not only the empty
-- state: on a second database in the same cluster (Neon's moqawel_test +
-- neondb, or a restore target) mq_server is already a member of mq_app
-- from the first database's 0010. Anything beyond that expected final
-- state is poison. The final state is re-verified exactly by Section L;
-- this block catches the poisoned state before any other step runs. NOTE:
-- the database owner itself is deliberately NOT asserted here (Neon's
-- neondb_owner legitimately has BYPASSRLS=true and CREATEROLE=true).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles
    WHERE rolname IN ('mq_server', 'mq_ops', 'mq_app')
      AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole)) THEN
    RAISE EXCEPTION '0010_m15_core pre-flight failed: a pre-existing mq_app / mq_server / mq_ops role has SUPERUSER, BYPASSRLS, CREATEDB or CREATEROLE. Remove the excess privilege (or drop the stray role) before applying.';
  END IF;
  -- Members of mq_server / mq_ops: only the applying owner, and only with
  -- the automatic creator membership PostgreSQL grants when a non-superuser
  -- CREATEROLE role creates a role (ADMIN OPTION, no INHERIT, no SET;
  -- verified empirically 2026-12-01 on a towner cluster: CREATE ROLE
  -- mq_server leaves mq_server <- towner with admin_option=true,
  -- inherit/set=false, grantor the bootstrap superuser). A superuser
  -- creator gets no such row, so a superuser-owned database has none.
  -- The owner gains nothing new from it: CREATEROLE already lets it grant
  -- membership in any non-superuser role. Any other member, or any other
  -- option combination, is a poisoned state and fails here. (mq_server
  -- gains its mq_app membership below.) to_regrole() is used (not the
  -- ::regrole cast) because mq_server / mq_ops may not exist yet on a
  -- fresh database, and the cast would raise. The grantor is deliberately
  -- NOT asserted: it is the bootstrap superuser and varies by host.
  IF EXISTS (SELECT 1 FROM pg_auth_members
    WHERE roleid IN (to_regrole('mq_server'), to_regrole('mq_ops'))
      AND NOT (member = current_user::regrole AND admin_option AND NOT inherit_option AND NOT set_option)) THEN
    RAISE EXCEPTION '0010_m15_core pre-flight failed: an unexpected membership grants mq_server or mq_ops to another role.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = to_regrole('mq_app')) THEN
    RAISE EXCEPTION '0010_m15_core pre-flight failed: mq_app is a member of another role.';
  END IF;
  -- mq_server as a member: only of mq_app, SET only (no ADMIN, no
  -- INHERIT) — the state 0010 itself creates, which legitimately already
  -- exists when 0010 runs on a second database in the same cluster.
  -- mq_ops as a member: of nothing, ever.
  IF EXISTS (SELECT 1 FROM pg_auth_members
    WHERE member = to_regrole('mq_server')
      AND NOT (roleid = to_regrole('mq_app') AND NOT admin_option AND NOT inherit_option AND set_option)) THEN
    RAISE EXCEPTION '0010_m15_core pre-flight failed: mq_server is a member of a role other than mq_app (SET only).';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = to_regrole('mq_ops')) THEN
    RAISE EXCEPTION '0010_m15_core pre-flight failed: mq_ops is already a member of a role.';
  END IF;
  -- Members of mq_app before this migration: only the applying owner
  -- (0009) and/or mq_server (SET only) — the latter when 0010 already ran
  -- on another database in this cluster. Any other member is poison.
  IF EXISTS (SELECT 1 FROM pg_auth_members
    WHERE roleid = to_regrole('mq_app')
      AND member <> current_user::regrole
      AND NOT (member = to_regrole('mq_server') AND NOT admin_option AND NOT inherit_option AND set_option)) THEN
    RAISE EXCEPTION '0010_m15_core pre-flight failed: mq_app has a member other than the applying owner or mq_server (SET only). Investigate before applying.';
  END IF;
END $$;
-- mq_server: the only role the application server connects as. LOGIN,
-- NOINHERIT (it must never inherit privileges), no superuser / createdb /
-- createrole / bypassrls. It may SET ROLE mq_app (WITH SET TRUE) and nothing
-- else by membership.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mq_server') THEN
    CREATE ROLE mq_server LOGIN NOINHERIT;
  END IF;
END $$;
-- Only LOGIN / NOINHERIT are set here: NOSUPERUSER / NOBYPASSRLS /
-- NOCREATEDB / NOCREATEROLE are already the defaults at creation, and
-- changing SUPERUSER / BYPASSRLS requires a superuser (a non-superuser
-- owner such as Neon's neondb_owner cannot ALTER them). The section-L
-- self-checks fail the migration loudly if any of those attributes is set.
ALTER ROLE mq_server WITH LOGIN NOINHERIT;

-- mq_ops: the operator role for maintenance scripts only (system audit
-- events). Its credentials live in maintenance-script environment only,
-- NEVER in the application server's environment.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mq_ops') THEN
    CREATE ROLE mq_ops LOGIN NOINHERIT;
  END IF;
END $$;
ALTER ROLE mq_ops WITH LOGIN NOINHERIT;

-- mq_app: harden the existing tenant role. NOLOGIN (it can never connect
-- directly); NOINHERIT (it must never inherit privileges through a future
-- accidental membership).
ALTER ROLE mq_app WITH NOLOGIN NOINHERIT;

-- Membership: mq_server may SET ROLE mq_app (INHERIT NO / SET YES /
-- ADMIN NO). PG 16+ supports WITH SET TRUE; on older servers fall back to
-- a plain grant (same membership, SET allowed by default pre-16 behaviour
-- is NOT the same — so refuse loudly below PG 16 instead).
DO $$ BEGIN
  IF current_setting('server_version_num')::int < 160000 THEN
    RAISE EXCEPTION '0010_m15_core requires PostgreSQL 16+ (WITH SET TRUE)';
  END IF;
  EXECUTE 'GRANT mq_app TO mq_server WITH SET TRUE';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ============================================================================
-- B. Session issuance proof (M-15): key table, proof columns, revoke all
-- existing sessions (no backfill — a backfill would legitimise any forged
-- pre-migration session row).
-- ============================================================================
CREATE TABLE session_issuer_keys (
  key_version int PRIMARY KEY,
  key_bytes bytea NOT NULL CHECK (length(key_bytes) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz
);
-- RLS without FORCE and without any policy: no role except the owner (via
-- SECURITY DEFINER functions) can read or write keys. This table is
-- EXCLUDED from backups and is never restored — ENFORCED by
-- scripts/backup.mjs v3 (format moqawel-backup-2:
-- EXCLUDED_FROM_BACKUP, manifest excluded_tables, and restore() refuses
-- any old-format manifest containing a session_issuer_keys entry).
-- After any restore the keys are regenerated in-DB (gen_random_bytes)
-- and every pre-restore session is revoked inside the same restore
-- transaction; proofs issued under the old key can never verify again
-- (the key bytes they were computed with no longer exist). v2's §B
-- comment claimed this exclusion while backup.mjs copied the table
-- verbatim — that claim was false in practice (v2 T35) and is corrected
-- here by the companion-script fix, not by this comment alone.
ALTER TABLE session_issuer_keys ENABLE ROW LEVEL SECURITY;

-- First issuer key (version 1). Rotation: insert a new version, keep the
-- old one valid for an overlap of 2x the session TTL (24h at TTL 12h),
-- then set retired_at. New sessions always use the newest non-retired key.
INSERT INTO session_issuer_keys(key_version, key_bytes)
VALUES (1, public.gen_random_bytes(32));

ALTER TABLE sessions ADD COLUMN proof bytea;
ALTER TABLE sessions ADD COLUMN key_version int REFERENCES session_issuer_keys(key_version);

-- Invalidate every pre-migration session: none of them carries a proof.
UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL;

-- ============================================================================
-- C. New tables: bootstrap_claims, company_creation_requests.
-- ============================================================================
-- bootstrap_claims: one row per company-creation transaction in flight.
-- The bootstrap RLS policies (section F) only authorise role seeding while
-- a claim for this company exists in THIS transaction (txid match). The
-- table is always empty outside a company-creation transaction; any
-- committed row in it is an anomaly to investigate.
CREATE TABLE bootstrap_claims (
  company_id uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  txid xid8 NOT NULL,
  -- v2: the verified creator this claim was issued for (NULL only for
  -- owner/maintenance inserts, which create no membership and no audit
  -- row). The seed trigger asserts the claim's creator matches the
  -- verified session user before writing the company.create audit row, so
  -- the audit row's actor is bound to the claim itself — not merely to
  -- whoever happened to hold the session when the trigger ran.
  creator_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- RLS without FORCE and without any policy: only the table owner (via the
-- SECURITY DEFINER seed trigger) can read or write it.
ALTER TABLE bootstrap_claims ENABLE ROW LEVEL SECURITY;

-- company_creation_requests: idempotency for POST /api/companies. The key
-- is supplied by the client (UUID v4, Idempotency-Key header, mandatory at
-- the API). Scope is (creator, operation='company.create', key) — never
-- company_id, which does not exist before creation.
CREATE TABLE company_creation_requests (
  creator_user_id uuid NOT NULL REFERENCES users(id),
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  result_company_id uuid REFERENCES companies(id),
  result_status text NOT NULL DEFAULT 'pending' CHECK (result_status IN ('pending', 'created')),
  result_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (creator_user_id, idempotency_key)
);
-- RLS without FORCE and without any policy: only the owner (via the
-- SECURITY DEFINER create_company function) touches this table.
ALTER TABLE company_creation_requests ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- D. Trusted session context (plan §4.5 (و)): verified_* functions.
-- ============================================================================
-- Canonical proof input: user_id | token_hash | expires_at (UTC, ISO with
-- microseconds). The same expression is used by create_session (issue) and
-- by verified_session (verify); there is exactly one place that defines it.
CREATE OR REPLACE FUNCTION public.compute_session_proof(
  p_user_id uuid, p_token_hash text, p_expires_at timestamptz, p_key_version int
) RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT public.hmac(
    convert_to(
      p_user_id::text || '|' || p_token_hash || '|' ||
      to_char(p_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'UTF8'),
    k.key_bytes, 'sha256')
  FROM public.session_issuer_keys k
  WHERE k.key_version = p_key_version
$$;

-- The verified session behind app.session_token_hash (a SHA-256 of the
-- bearer token; the token itself never enters the database). Fail-closed:
-- missing/empty hash, revoked, expired, missing proof, unknown key version,
-- or a proof mismatch all yield NO ROW (NULL to the callers).
-- NOTE: this deliberately does NOT check membership. Membership is checked
-- by verified_company_id() and by lock_active_membership() where it belongs.
CREATE OR REPLACE FUNCTION public.verified_session()
RETURNS TABLE(user_id uuid, company_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s.user_id, s.active_company_id
  FROM public.sessions s
  WHERE s.token_hash = nullif(current_setting('app.session_token_hash', true), '')
    AND s.revoked_at IS NULL
    AND s.expires_at > statement_timestamp()
    AND s.proof IS NOT NULL
    AND s.key_version IS NOT NULL
    AND s.proof = public.compute_session_proof(s.user_id, s.token_hash, s.expires_at, s.key_version)
$$;

CREATE OR REPLACE FUNCTION public.verified_user_id()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT user_id FROM public.verified_session()
$$;

-- The verified active company: a valid session AND an active membership in
-- the session's active company. Revocation/suspension takes effect at the
-- next statement boundary under READ COMMITTED (it is NOT described as
-- "immediate" inside a running transaction) — EXCEPT inside a transaction
-- that called lock_active_membership() (v2): there the session row is
-- SHARE-locked, so no concurrent change can take effect at all until the
-- transaction ends; only the session's own expiry (time-based) can turn
-- the result to NULL mid-transaction, and that fails closed.
CREATE OR REPLACE FUNCTION public.verified_company_id()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s.company_id FROM public.verified_session() s
  WHERE s.company_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.memberships m
      WHERE m.user_id = s.user_id
        AND m.company_id = s.company_id
        AND m.status = 'active'
    )
$$;

-- Session operations (M-15). mq_server has NO direct grant on sessions at
-- all: every session read/write goes through these five functions, so a
-- bulk dump of token hashes is impossible from the application role.
-- Each function refuses any session_user other than mq_server, so even a
-- future accidental EXECUTE grant to another role cannot be used.
-- v4.1 (M1): each guard ALSO requires the role GUC to be 'none'
-- (current_setting('role', true) <> 'none' refuses). SET ROLE does not
-- change session_user, so a session_user-only guard is blind after
-- SET [LOCAL] ROLE mq_app — the guard must check the role GUC, which
-- reads 'mq_app' after SET ROLE and 'none' otherwise, including inside
-- a SECURITY DEFINER function (verified by probe 2026-12-01; the
-- review's prescribed current_user check was tested and is WRONG there:
-- current_user inside a DEFINER function is always the function owner).
-- No legitimate caller runs these functions after SET ROLE: the lock
-- runs before it, and the session functions run as mq_server.
-- v3: this function now carries the session_user guard its five sibling
-- functions already had (v2's comment claimed the guard for all six
-- session functions, but the code had it for five — this one relied on
-- its EXECUTE grant alone). Defence in depth: even a future accidental
-- EXECUTE grant to another role cannot be used to read sessions.
CREATE OR REPLACE FUNCTION public.get_session_by_hash(p_token_hash text)
RETURNS TABLE(id uuid, user_id uuid, active_company_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF session_user <> 'mq_server' OR current_setting('role', true) <> 'none' THEN
    RAISE EXCEPTION 'get_session_by_hash is only callable as mq_server' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT s.id, s.user_id, s.active_company_id
  FROM public.sessions s
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > statement_timestamp()
    AND s.proof IS NOT NULL
    AND s.key_version IS NOT NULL
    AND s.proof = public.compute_session_proof(s.user_id, s.token_hash, s.expires_at, s.key_version);
END $$;

CREATE OR REPLACE FUNCTION public.create_session(
  p_token_hash text, p_user_id uuid, p_expires_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_key int;
  v_id uuid;
BEGIN
  IF session_user <> 'mq_server' OR current_setting('role', true) <> 'none' THEN
    RAISE EXCEPTION 'create_session is only callable as mq_server' USING ERRCODE = '42501';
  END IF;
  -- v4.1 (M4): serialise login against revoke_other_sessions for this
  -- user. revoke_other_sessions takes the same per-user advisory xact
  -- lock before scanning, so a login that starts while a revocation is
  -- running waits until the revocation finishes (and is then revoked
  -- with the rest) instead of committing a live session the revocation
  -- never saw. The lock is transaction-scoped (released at COMMIT /
  -- ROLLBACK) and keyed by user id under a fixed class key (727271).
  PERFORM pg_advisory_xact_lock(727271, hashtext('m15:' || p_user_id::text));
  SELECT key_version INTO v_key
  FROM public.session_issuer_keys
  WHERE retired_at IS NULL
  ORDER BY key_version DESC LIMIT 1;
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'no active session issuer key' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.sessions(id, token_hash, user_id, expires_at, key_version, proof)
  VALUES (
    gen_random_uuid(), p_token_hash, p_user_id, p_expires_at, v_key,
    public.compute_session_proof(p_user_id, p_token_hash, p_expires_at, v_key)
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.revoke_session_by_hash(p_token_hash text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF session_user <> 'mq_server' OR current_setting('role', true) <> 'none' THEN
    RAISE EXCEPTION 'revoke_session_by_hash is only callable as mq_server' USING ERRCODE = '42501';
  END IF;
  -- v4.1 (D-V4-01), v4.2 (D-V4-01-R1): refuse inside a locked
  -- transaction. The lock is recorded in the per-backend registry table
  -- pg_temp.m15_locked_txn AND as a transaction-scoped advisory lock
  -- (class key 727273, re-derived from pg_locks), both armed by
  -- lock_active_membership(); neither is writable by any application
  -- role, so unlike the v4 GUC flag the guard cannot be cleared or
  -- forged by mq_server (DISCARD TEMP kills only the registry — the
  -- advisory layer still refuses). 42501, same code and message as v4,
  -- so server mappings are unchanged.
  IF public.m15_locked_txn_active() THEN
    RAISE EXCEPTION 'session switch/revoke forbidden inside a locked transaction' USING ERRCODE = '42501';
  END IF;
  UPDATE public.sessions SET revoked_at = now()
  WHERE token_hash = p_token_hash AND revoked_at IS NULL;
END $$;

CREATE OR REPLACE FUNCTION public.revoke_other_sessions(p_token_hash text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid;
  v_ids uuid[];
BEGIN
  IF session_user <> 'mq_server' OR current_setting('role', true) <> 'none' THEN
    RAISE EXCEPTION 'revoke_other_sessions is only callable as mq_server' USING ERRCODE = '42501';
  END IF;
  -- v4.1 (D-V4-01), v4.2 (D-V4-01-R1): refuse inside a locked
  -- transaction. The lock is recorded in the per-backend registry table
  -- pg_temp.m15_locked_txn AND as a transaction-scoped advisory lock
  -- (class key 727273, re-derived from pg_locks), both armed by
  -- lock_active_membership(); neither is writable by any application
  -- role, so unlike the v4 GUC flag the guard cannot be cleared or
  -- forged by mq_server (DISCARD TEMP kills only the registry — the
  -- advisory layer still refuses). 42501, same code and message as v4,
  -- so server mappings are unchanged.
  IF public.m15_locked_txn_active() THEN
    RAISE EXCEPTION 'session switch/revoke forbidden inside a locked transaction' USING ERRCODE = '42501';
  END IF;
  -- v3: rows are locked in deterministic id order, so two concurrent
  -- revocations of the same user's sessions can never deadlock against
  -- each other (both take the row locks in the same order). v2 claimed
  -- this with ORDER BY inside an IN subquery — but ORDER BY inside IN
  -- does NOT guarantee the order in which the outer UPDATE acquires row
  -- locks (the planner may ignore it). The order is now real, in two
  -- steps: FIRST a plain SELECT ... ORDER BY id FOR UPDATE locks the
  -- target rows in id order (FOR UPDATE is legal on a plain SELECT, and
  -- is NOT allowed on an aggregate — PostgreSQL 18 rejects
  -- "FOR UPDATE is not allowed with aggregate functions", which is
  -- exactly how the first v3 draft of this function failed at runtime),
  -- THEN array_agg collects exactly those already-locked ids. A row
  -- that is SHARE-locked by a running tenant transaction
  -- (lock_active_membership) blocks this UPDATE until that transaction
  -- ends, then the revocation takes effect — it is never silently
  -- skipped.
  -- v4.1 (M4): resolve the keeper through proof-verified
  -- get_session_by_hash(), not a bare sessions read: a revoked, expired
  -- or proof-tampered keeper no longer authorises revoking the user's
  -- other sessions. Then take the same per-user advisory xact lock
  -- create_session() takes, so a login racing this revocation waits
  -- until the scan below finishes instead of escaping it.
  SELECT user_id INTO v_user FROM public.get_session_by_hash(p_token_hash);
  IF v_user IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(727271, hashtext('m15:' || v_user::text));
  PERFORM 1 FROM public.sessions
  WHERE user_id = v_user AND token_hash <> p_token_hash AND revoked_at IS NULL
  ORDER BY id FOR UPDATE;
  SELECT array_agg(id ORDER BY id) INTO v_ids
  FROM public.sessions
  WHERE user_id = v_user AND token_hash <> p_token_hash AND revoked_at IS NULL;
  IF v_ids IS NULL THEN
    RETURN;
  END IF;
  UPDATE public.sessions SET revoked_at = now() WHERE id = ANY(v_ids);
END $$;

CREATE OR REPLACE FUNCTION public.set_session_company(p_token_hash text, p_company_id uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user uuid;
BEGIN
  IF session_user <> 'mq_server' OR current_setting('role', true) <> 'none' THEN
    RAISE EXCEPTION 'set_session_company is only callable as mq_server' USING ERRCODE = '42501';
  END IF;
  -- v4.1 (D-V4-01), v4.2 (D-V4-01-R1): refuse inside a locked
  -- transaction. The lock is recorded in the per-backend registry table
  -- pg_temp.m15_locked_txn AND as a transaction-scoped advisory lock
  -- (class key 727273, re-derived from pg_locks), both armed by
  -- lock_active_membership(); neither is writable by any application
  -- role, so unlike the v4 GUC flag the guard cannot be cleared or
  -- forged by mq_server (DISCARD TEMP kills only the registry — the
  -- advisory layer still refuses). 42501, same code and message as v4,
  -- so server mappings are unchanged.
  IF public.m15_locked_txn_active() THEN
    RAISE EXCEPTION 'session switch/revoke forbidden inside a locked transaction' USING ERRCODE = '42501';
  END IF;
  SELECT user_id INTO v_user FROM public.get_session_by_hash(p_token_hash);
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'invalid session' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships
    WHERE user_id = v_user AND company_id = p_company_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'not a member of this company' USING ERRCODE = '42501';
  END IF;
  UPDATE public.sessions SET active_company_id = p_company_id
  WHERE token_hash = p_token_hash;
END $$;

-- User registration / password change (v3 — the companion server change
-- needs these two paths as mq_server; v2 left signup and password change
-- with no mq_server path at all: mq_server holds SELECT only on users,
-- so the v2 server design would have failed both routes with
-- permission-denied. Both functions are SECURITY DEFINER, EXECUTE to
-- mq_server only, with the session_user guard every other server
-- function has. Password hashing stays server-side (scrypt in auth.ts):
-- these functions receive a hash, never a plaintext password.
-- register_user is called with NO session (signup precedes login), so it
-- must NOT require a verified session — the invite gate and phone
-- validation stay server-side in POST /api/auth/signup. A duplicate
-- phone raises 23505 on the users.phone UNIQUE constraint (server: 409).
-- change_user_password DOES require a verified session and refuses to
-- change any other user's password: verified_user_id() must equal
-- p_user_id. The server verifies the OLD password first (mq_server
-- SELECT on users) and revokes other sessions separately via
-- revoke_other_sessions() in the same serverTx.
CREATE OR REPLACE FUNCTION public.register_user(
  p_phone text, p_full_name text, p_password_hash text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF session_user <> 'mq_server' OR current_setting('role', true) <> 'none' THEN
    RAISE EXCEPTION 'register_user is only callable as mq_server' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.users(phone, full_name, password_hash)
  VALUES (p_phone, p_full_name, p_password_hash)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.change_user_password(
  p_user_id uuid, p_new_password_hash text
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF session_user <> 'mq_server' OR current_setting('role', true) <> 'none' THEN
    RAISE EXCEPTION 'change_user_password is only callable as mq_server' USING ERRCODE = '42501';
  END IF;
  IF public.verified_user_id() IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'cannot change another user password' USING ERRCODE = '42501';
  END IF;
  UPDATE public.users SET password_hash = p_new_password_hash WHERE id = p_user_id;
END $$;

-- List ALL companies of the verified session user (v3). The memberships
-- RLS policy exposes only the verified ACTIVE company to mq_server, so
-- without this function GET /api/me could not list a user's other
-- companies for the company picker / switcher. SECURITY DEFINER (the
-- function runs as the owner, so the RLS policy does not filter its
-- reads) — and every row is bound to verified_user_id(), so it can
-- never list another user's companies. EXECUTE to mq_server only, with
-- the session_user guard. Rows carry their membership status; the
-- server decides which are switchable (set_session_company already
-- requires status='active').
CREATE OR REPLACE FUNCTION public.list_my_companies()
RETURNS TABLE(company_id uuid, name_ar text, currency text, role text, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF session_user <> 'mq_server' OR current_setting('role', true) <> 'none' THEN
    RAISE EXCEPTION 'list_my_companies is only callable as mq_server' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  -- Casts: companies.currency is character(3), and PL/pgSQL RETURN QUERY
  -- is strict — a bpchar value does not match a declared text column
  -- ("structure of query does not match function result type").
  SELECT m.company_id, c.name_ar::text, c.currency::text, m.role::text, m.status::text
  FROM public.memberships m
  JOIN public.companies c ON c.id = m.company_id
  WHERE m.user_id = public.verified_user_id()
  ORDER BY c.name_ar, m.company_id;
END $$;

-- Session + membership lock (plan §4.5 (ط), alternative (b) — decided;
-- v2: SESSION ROW PINNING). The v1 function locked only the membership
-- row, which left a real hole: under READ COMMITTED, verified_company_id()
-- is re-evaluated at every statement, and set_session_company() /
-- revoke_*() UPDATE the sessions row — so the active company could change
-- in the middle of a running tenant transaction. This version pins the
-- session row itself FIRST (SELECT ... FOR SHARE on the one sessions row
-- identified by the token hash — token_hash is UNIQUE, 0002), then the
-- membership row. A FOR SHARE lock conflicts with UPDATE / DELETE /
-- FOR UPDATE on the same row, so any concurrent set_session_company(),
-- revoke_session_by_hash() or revoke_other_sessions() touching this
-- session blocks until this transaction COMMITs or ROLLBACKs, and a
-- session switch that is already in flight blocks this lock call the same
-- way (symmetric: whoever holds the conflicting lock wins, the other
-- waits up to lock_timeout, then 55P03). Identity is read from the LOCKED
-- row (not from a second unverified verified_* call), so every later
-- statement in the transaction sees the same user and company: the row
-- cannot change while it is locked, whatever snapshot READ COMMITTED
-- takes. Expiry is time-based, not a row update: if the session's
-- expires_at passes mid-transaction, later verified_* calls return NULL
-- (fail-closed: no rows visible, no switch to another company).
-- LOCK ORDER (mandatory, global — every path that touches more than one
-- of these rows must follow it, to prevent deadlocks):
--   1. session row FOR SHARE (this function, first statement after BEGIN
--      + setting app.session_token_hash, before SET LOCAL ROLE);
--   2. actor membership row FOR SHARE (this function);
--   3. role row (company_roles) — read/locked by role management only;
--   4. target membership row FOR UPDATE (member add/update);
--   5. data rows (as the operation itself locks them).
-- set_session_company() and revoke_*() lock only the sessions row(s) they
-- update (one row for set/revoke-by-hash; revoke_other_sessions updates
-- one user's rows in id order — see its note below), so they sit at step 1
-- of the same order and can never deadlock against a tenant transaction:
-- one side always waits, the other always proceeds. A session switch
-- attempted from INSIDE the tenant transaction itself (same connection)
-- used to SUCCEED by lock upgrade — a transaction never blocks on its own
-- SHARE lock, so the UPDATE upgraded it and the switch took effect inside
-- the transaction (v3 T40 recorded exactly that, with prevention
-- "server-side only"). v4 closes this at the DATABASE layer (D-V4-01):
-- lock_active_membership() arms the per-backend registry
-- (pg_temp.m15_locked_txn, v4.1) and — since v4.2 (D-V4-01-R1 root fix) —
-- a transaction-scoped advisory lock (class key 727273, per-transaction
-- key, re-derived from pg_locks by m15_locked_txn_active()); the three
-- mutating functions refuse with 42501 while either is armed on their
-- connection. The server's discipline
-- (never call them inside tenantTx/serverTxLocked) remains in place as
-- defence in depth; the DB guard is what makes the rule airtight.
-- Acceptance test T40 is rewritten in v4 to assert the new refusal.
-- No pinned identity is ever stored in a settable GUC: the ONLY identity
-- source is the sessions table, read by the DEFINER verified_* functions
-- from app.session_token_hash (a bearer-token hash, not an identity claim
-- — forging the hash only selects a different session row, whose proof
-- must still verify). app.session_token_hash itself is SET LOCAL by the
-- trusted server only, and mq_app cannot set GUCs that survive SET ROLE
-- (SET LOCAL is transaction-scoped; the value is empty again after
-- COMMIT/ROLLBACK — see M15-T14/T28).
-- lock_timeout (5s, decided by best practice under the 2026-12-01 mandate;
-- plan M-16) is set by the server on tenant transactions, not here: a
-- 55P03 then rolls the transaction back with 409 "membership in use".
CREATE OR REPLACE FUNCTION public.lock_active_membership()
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_hash text;
  v_user uuid;
  v_company uuid;
  v_role text;
BEGIN
  IF session_user <> 'mq_server' OR current_setting('role', true) <> 'none' THEN
    RAISE EXCEPTION 'lock_active_membership is only callable as mq_server' USING ERRCODE = '42501';
  END IF;
  v_hash := nullif(current_setting('app.session_token_hash', true), '');
  IF v_hash IS NULL THEN
    RAISE EXCEPTION 'no session hash set' USING ERRCODE = '42501';
  END IF;
  -- Step 1: pin the session row. The proof check is the same expression as
  -- verified_session(); the row is locked FOR SHARE, so its
  -- active_company_id / revoked_at / proof / expires_at cannot change
  -- until this transaction ends.
  SELECT s.user_id, s.active_company_id INTO v_user, v_company
  FROM public.sessions s
  WHERE s.token_hash = v_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > statement_timestamp()
    AND s.proof IS NOT NULL
    AND s.key_version IS NOT NULL
    AND s.proof = public.compute_session_proof(s.user_id, s.token_hash, s.expires_at, s.key_version)
  FOR SHARE;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'no verified session' USING ERRCODE = '42501';
  END IF;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'session has no active company' USING ERRCODE = '42501';
  END IF;
  -- Step 2: pin the actor's active membership row (SHARE), as v1 did.
  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.user_id = v_user AND m.company_id = v_company AND m.status = 'active'
  FOR SHARE;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'no active membership' USING ERRCODE = '42501';
  END IF;
  -- v4.1 (D-V4-01): arm the locked-transaction guard. From here until this
  -- transaction ends, set_session_company() / revoke_session_by_hash() /
  -- revoke_other_sessions() refuse with 42501 on THIS connection, and the
  -- sessions trigger refuses any direct UPDATE/DELETE of the sessions row:
  -- a switch/revoke attempted from inside a locked transaction can no
  -- longer succeed by lock upgrade (v3 T40 recorded that it did). The
  -- registry is a TEMP table (pg_temp.m15_locked_txn, ON COMMIT DELETE
  -- ROWS): it dies with COMMIT/ROLLBACK and is invisible to other
  -- connections, so a switch/revoke from another connection still blocks
  -- on the row lock as before and applies after this transaction ends.
  -- WHY NOT A GUC (v4 defect): set_config is executable by PUBLIC, so
  -- mq_server could clear or forge the v4 flag on its own connection
  -- (SET / RESET / set_config) and defeat the guard. A temp table
  -- created inside this SECURITY DEFINER function is owned by the
  -- migration owner; mq_server holds no privilege on it and cannot
  -- INSERT, DELETE, DROP or TRUNCATE it, and a squatted table (created
  -- by mq_server before the lock) fails the owner check below — the
  -- lock fails closed with 42501 instead of silently proceeding.
  -- The table is created lazily here (it cannot exist before the first
  -- lock on a backend), and the INSERT is dynamic SQL: the table is
  -- invisible to the planner at function-definition time, so a static
  -- INSERT would fail to plan on a backend that has never locked.
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.m15_locked_txn (
    xid xid8 NOT NULL PRIMARY KEY,
    session_hash text NOT NULL,
    locked_at timestamptz NOT NULL DEFAULT statement_timestamp()
  ) ON COMMIT DELETE ROWS;
  -- Squat defence: if the table already existed with a different owner
  -- (mq_server created it before the lock), fail closed — never arm a
  -- lock on a registry the application role controls.
  IF (SELECT relowner FROM pg_class WHERE oid = 'pg_temp.m15_locked_txn'::regclass) <> (SELECT oid FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'lock registry tampered' USING ERRCODE = '42501';
  END IF;
  EXECUTE 'INSERT INTO pg_temp.m15_locked_txn(xid, session_hash) VALUES (pg_current_xact_id(), $1) ON CONFLICT (xid) DO NOTHING' USING v_hash;
  -- v4.2 (D-V4-01-R1 root fix): ALSO take a transaction-scoped advisory
  -- lock, class key 727273 (new; M4 uses 727271, M5 uses 727272), with a
  -- PER-TRANSACTION key derived from the current xid. The guard helper
  -- re-derives locked state from pg_locks, so this layer survives
  -- everything that kills the temp registry: DISCARD TEMP drops the
  -- table but cannot touch a lock held by the lock manager (probe P01c),
  -- and DISCARD ALL / RESET ALL / SET ROLE / RESET ROLE /
  -- pg_advisory_unlock_all() leave it held (P02–P06). The key MUST be
  -- per-transaction, not fixed and not per-session: a fixed key would
  -- make a second backend's lock() BLOCK behind the first (probe P10a),
  -- and a per-session key would serialize concurrent same-session
  -- transactions; per-xid keys never collide across concurrent
  -- transactions (P19) and a same-transaction re-take succeeds
  -- immediately (double lock, T58). A 32-bit hash collision between two
  -- concurrent xids is possible in principle (~2^-32 per pair) and
  -- would only cause a wait up to lock_timeout, never a bypass.
  -- ROLLBACK TO a pre-lock savepoint releases this lock together with
  -- the registry row and the locked work (probe P07b; T57 semantics).
  PERFORM pg_advisory_xact_lock(727273, hashtext('m15:lock:' || pg_current_xact_id()::text));
  RETURN v_role;
END $$;

-- Locked-transaction registry: read side (v4.1, D-V4-01; v4.2 adds the
-- advisory layer, D-V4-01-R1). Returns true exactly when the current
-- transaction holds a lock armed by lock_active_membership() on THIS
-- backend: EITHER a row in the temp registry for the current xid OR a
-- class-727273 advisory xact lock held by this backend (re-derived from
-- pg_locks). VOLATILE (never cached across statements) and SECURITY
-- DEFINER with a fixed search_path, so the check runs as the migration
-- owner and cannot be influenced by the caller's role or search_path.
-- EXECUTE is revoked from PUBLIC and granted to nobody (precedent:
-- compute_session_proof / verified_session): only the DEFINER guarded
-- functions and the sessions trigger may call it. A squatted registry
-- (wrong owner) fails closed with 42501, exactly as the lock does.
-- WHY pg_locks, AND WHY NO vxid FILTER: the advisory lock is held by the
-- lock manager, not by any object mq_server can mutate — DISCARD TEMP,
-- RESET ALL, role games and unlock calls cannot clear it (probes
-- P01–P06). pg_locks is readable by any role (P11) and by a DEFINER
-- function owned by a non-superuser (P14). virtualtransaction is NOT
-- used as a filter: the follow-up probe proved it tracks the CURRENT
-- vxid for session-level locks too, so it cannot discriminate the two
-- levels — the check is classid-only, and a session-level class-727273
-- lock is therefore (fail-closed) seen as locked (residual R1-NEW).
CREATE OR REPLACE FUNCTION public.m15_locked_txn_active()
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_rel regclass;
  v_found boolean;
BEGIN
  -- v4.2 (D-V4-01-R1, primary source): a class-727273 advisory lock held
  -- by this backend means this transaction is locked, whatever happened
  -- to the temp registry (DISCARD TEMP, DROP, TRUNCATE — all proved).
  IF EXISTS (SELECT 1 FROM pg_locks
             WHERE locktype = 'advisory' AND pid = pg_backend_pid()
               AND granted AND classid = 727273) THEN
    RETURN TRUE;
  END IF;
  v_rel := to_regclass('pg_temp.m15_locked_txn');
  IF v_rel IS NULL THEN
    RETURN FALSE;
  END IF;
  IF (SELECT relowner FROM pg_class WHERE oid = v_rel) <> (SELECT oid FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'lock registry tampered' USING ERRCODE = '42501';
  END IF;
  EXECUTE 'SELECT EXISTS(SELECT 1 FROM pg_temp.m15_locked_txn WHERE xid = pg_current_xact_id())' INTO v_found;
  RETURN v_found;
END $$;

-- Sessions mutation guard (v4.1, D-V4-01; v4.2 advisory layer): no UPDATE
-- or DELETE of any sessions row may execute inside a locked transaction,
-- whatever path attempts it — including a DEFINER helper that bypasses
-- the guarded functions' checks (the guarded functions refuse first;
-- this trigger is the second layer, and the only layer for direct row
-- writes). It calls the same helper, so since v4.2 it fires on the
-- advisory lock too — even after DISCARD TEMP drops the registry.
-- INSERT is not covered (create_session INSERTs a new row; it never
-- runs inside a locked transaction in the server flow, and an INSERT
-- cannot change the pinned session's company). The migration's own
-- one-time UPDATE of sessions (Section B, :356) runs with no registry
-- row, so it is unaffected. TRUNCATE does not fire row triggers, but
-- no application role holds TRUNCATE on sessions (owner trusted, R-07).
CREATE OR REPLACE FUNCTION public.m15_sessions_locked_txn_guard()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF public.m15_locked_txn_active() THEN
    RAISE EXCEPTION 'session switch/revoke forbidden inside a locked transaction' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  ELSE
    RETURN NEW;
  END IF;
END $$;
CREATE TRIGGER m15_sessions_no_mutation_in_locked_txn BEFORE UPDATE OR DELETE ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.m15_sessions_locked_txn_guard();

-- ============================================================================
-- E. RLS: replace the app.company_id policies on the 13 tenant tables with
-- verified_company_id() policies, and enable RLS on the four target tables.
-- ============================================================================
-- The 13 tables keep their policy NAMES (<table>_tenant); only the
-- expression changes. app.company_id is no longer read by any policy:
-- a forged app.company_id value has no effect whatsoever.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['projects','files','chat_messages','contracts','boq_items','payment_certificates','certificate_lines','custodies','custody_entries','expenses','warehouses','stock_items','stock_movements'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (company_id = public.verified_company_id()) WITH CHECK (company_id = public.verified_company_id())', t || '_tenant', t);
  END LOOP;
END $$;

-- memberships: ENABLE RLS WITHOUT FORCE. No FORCE is load-bearing: the
-- verified_* SECURITY DEFINER functions read memberships, and with FORCE
-- they would recurse into themselves (policy -> function -> memberships ->
-- policy ...) until "stack depth limit exceeded". The table owner bypasses
-- RLS without FORCE, so the functions read freely; mq_app / mq_server are
-- fully governed by the policy.
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY memberships_tenant ON memberships
  USING (company_id = public.verified_company_id())
  WITH CHECK (company_id = public.verified_company_id());

-- company_roles / role_permissions: ENABLE RLS WITH FORCE (the owner is
-- governed too, unless it has BYPASSRLS — Neon neondb_owner does; see the
-- header note). Two policies each (plus a v4.1 H1 SELECT bootstrap policy
-- on company_roles only): the tenant policy for role management, and the
-- bootstrap policy, which authorises ONLY the owner, ONLY for INSERT, and
-- ONLY while a bootstrap claim for that company exists in this
-- transaction. The bootstrap policy's TO clause names the migration owner
-- dynamically (current_user at apply time), so this file works on any host
-- regardless of the owner's name.
ALTER TABLE company_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY company_roles_tenant ON company_roles
  USING (company_id = public.verified_company_id())
  WITH CHECK (company_id = public.verified_company_id());
DO $$ BEGIN
  EXECUTE format(
    'CREATE POLICY company_roles_bootstrap ON company_roles FOR INSERT TO %I ' ||
    'WITH CHECK (EXISTS (SELECT 1 FROM public.bootstrap_claims b ' ||
    'WHERE b.company_id = company_roles.company_id AND b.txid = pg_current_xact_id()))',
    current_user);
END $$;
-- v4.1 (H1): the seed functions (seed_contract_perms /
-- seed_accounting_perms / seed_stock_perms) gate their INSERTs on a READ
-- of company_roles (EXISTS ... WHERE company_id = cid AND key = r). On
-- a NOBYPASSRLS owner, FORCE RLS hides the just-inserted roles from that
-- read — the tenant policy only exposes the OLD verified company, not
-- the company being created — so the three seed INSERTs silently
-- inserted zero rows: a new company got 10 roles but only 42 of 83
-- permission rows. This narrow FOR SELECT bootstrap policy lets ONLY the
-- applying owner read company_roles rows for a company with a live
-- bootstrap claim in this transaction (the same claim shape as the
-- INSERT policy); it grants nothing to any application role and changes
-- no other read path. role_permissions needs no SELECT policy: the seed
-- functions never read it, they only INSERT into it (covered by the
-- INSERT bootstrap policy).
DO $$ BEGIN
  EXECUTE format(
    'CREATE POLICY company_roles_bootstrap_select ON company_roles FOR SELECT TO %I ' ||
    'USING (EXISTS (SELECT 1 FROM public.bootstrap_claims b ' ||
    'WHERE b.company_id = company_roles.company_id AND b.txid = pg_current_xact_id()))',
    current_user);
END $$;

ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY role_permissions_tenant ON role_permissions
  USING (company_id = public.verified_company_id())
  WITH CHECK (company_id = public.verified_company_id());
DO $$ BEGIN
  EXECUTE format(
    'CREATE POLICY role_permissions_bootstrap ON role_permissions FOR INSERT TO %I ' ||
    'WITH CHECK (EXISTS (SELECT 1 FROM public.bootstrap_claims b ' ||
    'WHERE b.company_id = role_permissions.company_id AND b.txid = pg_current_xact_id()))',
    current_user);
END $$;

-- audit_log: ENABLE RLS WITHOUT FORCE. Three policies: the tenant policy
-- governs mq_app INSERTs (WITH CHECK against the verified company; note
-- mq_app has no SELECT grant, so the USING clause is inert for reads),
-- the system policy governs mq_ops (and the owner on hosts without
-- BYPASSRLS) INSERTs of named system events only, and the operator-select
-- policy (v2: system events only) governs mq_ops reads. The named list is
-- closed: any new system event needs an explicit policy change + review.
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
-- The tenant policy is restricted TO mq_app, mq_server on purpose: the
-- policy expression calls verified_company_id(), and a role without EXECUTE
-- on it (mq_ops) would fail EVERY audit_log statement with "permission
-- denied for function" at policy-evaluation time. The owner needs no entry
-- here: it bypasses RLS without FORCE on any host.
CREATE POLICY audit_log_tenant ON audit_log TO mq_app, mq_server
  USING (company_id = public.verified_company_id())
  WITH CHECK (company_id = public.verified_company_id());
-- Operator reads (v2 — narrowed): mq_ops may SELECT SYSTEM events only
-- (company_id IS NULL AND actor_user_id IS NULL AND action in the named
-- list). The v1 policy (USING (true)) exposed every tenant's audit rows
-- to the operator role. Operational need for keeping a read at all (rather
-- than removing it): maintenance scripts verify backup / restore /
-- migration runs by reading the system.* rows they wrote, without holding
-- owner credentials and without seeing tenant data. Rejected alternative:
-- removing the SELECT entirely — it would force routine verification to
-- run as the database owner, a wider privilege than this narrow read.
-- Tenant rows (any row with a company or an actor) are invisible to
-- mq_ops: a SELECT returns 0 rows for them, never an error that leaks
-- their existence.
CREATE POLICY audit_log_ops_select ON audit_log FOR SELECT TO mq_ops
  USING (company_id IS NULL AND actor_user_id IS NULL AND action IN
    ('system.migrate', 'system.backup', 'system.restore', 'system.setup', 'system.role_grant', 'system.restore_verification'));
DO $$ BEGIN
  EXECUTE format(
    'CREATE POLICY audit_log_system ON audit_log FOR INSERT TO %I, mq_ops ' ||
    'WITH CHECK (company_id IS NULL AND actor_user_id IS NULL AND action IN ' ||
    '(''system.migrate'', ''system.backup'', ''system.restore'', ''system.setup'', ''system.role_grant'', ''system.restore_verification''))',
    current_user);
END $$;

-- ============================================================================
-- F. Bootstrap closure (plan §4.5 (ز)): the seed trigger becomes
-- SECURITY DEFINER and owns the whole company creation atomically, and
-- create_company() becomes the ONLY application entry point.
-- ============================================================================
-- The trigger: (1) verifies nothing about the caller itself — it runs as
-- the owner; the caller is constrained by WHO can insert into companies
-- (nobody in the application: mq_app and mq_server have no INSERT grant)
-- and by create_company()'s session_user guard. (2) Creates the claim —
-- v2: bound to the verified creator when the insert came from the
-- application server (session_user = 'mq_server'); creator NULL for
-- owner/maintenance inserts, which create no membership and no audit row.
-- (3) Seeds the four role/permission sets. (4) If the insert came from the
-- server: creates the owner's membership, then RE-READS the live claim and
-- asserts its creator still matches the verified creator, and only then
-- writes the company.create audit row with that creator as actor — so the
-- audit row's identity is bound to the claim, and the narrow bootstrap
-- path is the only in-transaction producer of company.create.
-- (5) Deletes the claim immediately (single-use: a second seeding in the
-- same transaction finds no claim and fails the bootstrap policy).
-- (6) Returns NEW. Owner/maintenance inserts (setup-check probes, restore,
-- direct owner inserts) seed roles only: no membership, no audit row.
-- NOTE on the audit_insert_check owner exemption (deliberate, v2): the
-- trigger does NOT gate owner inserts on a live claim, because backup.mjs
-- restore inserts audit rows (including company.create rows) as the owner
-- in a normal transaction, with only the seed trigger disabled — gating
-- owner inserts would break restore. The owner is trusted operationally
-- (risk R-07: the owner can disable triggers anyway, so a trigger-based
-- gate against the owner would be theatre). The binding that matters is
-- the one enforced here and in audit_insert_check for mq_app/mq_server:
-- no application role can produce a company.create audit row without a
-- live, creator-bound claim.
CREATE OR REPLACE FUNCTION public.companies_seed_roles()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_creator uuid;
  v_claim_creator uuid;
BEGIN
  IF session_user = 'mq_server' THEN
    v_creator := public.verified_user_id();
    IF v_creator IS NULL THEN
      RAISE EXCEPTION 'company creation requires a verified session user' USING ERRCODE = '42501';
    END IF;
  END IF;
  INSERT INTO public.bootstrap_claims(company_id, txid, creator_user_id)
  VALUES (NEW.id, pg_current_xact_id(), v_creator);
  PERFORM public.seed_company_roles(NEW.id);
  PERFORM public.seed_contract_perms(NEW.id);
  PERFORM public.seed_accounting_perms(NEW.id);
  PERFORM public.seed_stock_perms(NEW.id);
  IF session_user = 'mq_server' THEN
    INSERT INTO public.memberships(user_id, company_id, role)
    VALUES (v_creator, NEW.id, 'owner');
    -- Bind the audit row to the live claim: re-read it and require the
    -- creator to match. (Unreachable in normal operation — the claim was
    -- just written with this creator in this transaction — but the check
    -- makes the binding explicit and fails loudly if the claim was
    -- tampered with between the two statements.)
    SELECT creator_user_id INTO v_claim_creator
    FROM public.bootstrap_claims
    WHERE company_id = NEW.id AND txid = pg_current_xact_id();
    IF v_claim_creator IS DISTINCT FROM v_creator THEN
      RAISE EXCEPTION 'bootstrap claim creator does not match the verified creator' USING ERRCODE = '42501';
    END IF;
    INSERT INTO public.audit_log(company_id, actor_user_id, action, entity, entity_id)
    VALUES (NEW.id, v_creator, 'company.create', 'company', NEW.id::text);
  END IF;
  DELETE FROM public.bootstrap_claims
  WHERE company_id = NEW.id AND txid = pg_current_xact_id();
  RETURN NEW;
END $$;
-- The AFTER INSERT trigger on companies already exists (0004); replacing
-- the function is enough — the trigger itself is untouched.

-- create_company(): the only application entry point for creating a
-- company. SECURITY DEFINER, owned by the migration owner, EXECUTE to
-- mq_server only. Steps: (1) session_user guard — the owner itself is
-- refused (there is no maintenance path that creates a company without a
-- session); (2) verified creator; (3) mandatory idempotency key;
-- (4) currency allow-list (same list as the companies CHECK); (5) reserve
-- the idempotency key in this transaction (INSERT ... ON CONFLICT DO
-- NOTHING, then SELECT ... FOR UPDATE on conflict: same key + same payload
-- returns the stored result with duplicate=true; same key + different
-- payload raises 23505, which the server maps to 409); (6) insert the
-- company (fires the seed trigger); (7) store the result; (8) return
-- (company_id, duplicate). Runs inside the caller's transaction; it never
-- COMMITs itself. Isolation is READ COMMITTED (the default; the guarantee
-- comes from the unique key, not from the snapshot).
CREATE OR REPLACE FUNCTION public.create_company(
  p_name_ar text, p_name_en text, p_currency text, p_idempotency_key text
) RETURNS TABLE(company_id uuid, duplicate boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_creator uuid;
  v_hash text;
  v_req record;
  v_company_id uuid;
BEGIN
  IF session_user <> 'mq_server' OR current_setting('role', true) <> 'none' THEN
    RAISE EXCEPTION 'create_company is only callable as mq_server' USING ERRCODE = '42501';
  END IF;
  v_creator := public.verified_user_id();
  IF v_creator IS NULL THEN
    RAISE EXCEPTION 'create_company requires a verified session user' USING ERRCODE = '42501';
  END IF;
  IF p_idempotency_key IS NULL OR p_idempotency_key = '' THEN
    RAISE EXCEPTION 'idempotency key required' USING ERRCODE = '23514';
  END IF;
  IF p_currency NOT IN ('EGP', 'SAR', 'USD', 'AED', 'KWD') THEN
    RAISE EXCEPTION 'unsupported currency' USING ERRCODE = '23514';
  END IF;
  -- v2: canonical JSONB digest (no '|' join). The v1 join was ambiguous:
  -- ('a|b', 'c', 'EGP') and ('a', 'b|c', 'EGP') both produced the string
  -- 'a|b|c|EGP', so the second payload would wrongly be treated as a
  -- duplicate of the first. jsonb_build_object with FIXED keys is
  -- unambiguous: field boundaries are encoded in the JSONB structure
  -- itself, and jsonb stores object keys in a deterministic order, so the
  -- ::text rendering is canonical for a given set of values.
  -- NORMALISATION (applied before hashing, and only here — the stored
  -- values keep the caller's original text):
  --   * name_ar / name_en: NULL becomes '', surrounding whitespace is
  --     trimmed (btrim) — surrounding spaces are insignificant, so a
  --     retry that adds a trailing space is still the same request;
  --   * case is PRESERVED (including Arabic as-is): 'Acme' and 'acme'
  --     are different payloads and must produce different hashes;
  --   * internal spacing and separators ('|', '/', quotes, newlines) are
  --     preserved exactly — JSONB quoting makes them unambiguous;
  --   * currency is trimmed and upper-cased. (The allow-list check above
  --     still accepts only the five uppercase codes, so upper() is a
  --     no-op for every accepted value; it exists so the hash definition
  --     does not depend on the check order.)
  -- Rejected alternative: length-prefixed encoding ('<len>:<value>' per
  -- field) — equally unambiguous, but harder to audit in SQL and easier
  -- to get wrong in a future edit; JSONB is the standard canonical form
  -- and can be reproduced with a one-line query.
  v_hash := encode(
    public.digest(
      convert_to(
        jsonb_build_object(
          'name_ar', btrim(coalesce(p_name_ar, '')),
          'name_en', btrim(coalesce(p_name_en, '')),
          'currency', upper(btrim(p_currency))
        )::text,
        'UTF8'),
      'sha256'),
    'hex');
  INSERT INTO public.company_creation_requests(
    creator_user_id, idempotency_key, request_hash, result_status)
  VALUES (v_creator, p_idempotency_key, v_hash, 'pending')
  ON CONFLICT (creator_user_id, idempotency_key) DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO v_req
    FROM public.company_creation_requests
    WHERE creator_user_id = v_creator AND idempotency_key = p_idempotency_key
    FOR UPDATE;
    IF NOT FOUND THEN
      -- v4.1 (L1): the conflicting row vanished between the reserve
      -- INSERT and this SELECT — its transaction rolled back in between
      -- (ON CONFLICT DO NOTHING saw the uncommitted row, the SELECT
      -- does not). The v4 code then read fields of a NULL record and
      -- crashed with 500. Re-reserve once: if the re-reserve inserts,
      -- this call owns a fresh reservation (v_req stays NULL) and falls
      -- through to create the company; if it conflicts again, re-read
      -- the row — it must exist now, and a second consecutive vanish
      -- is a 40001 retry instead of a 500.
      INSERT INTO public.company_creation_requests(
        creator_user_id, idempotency_key, request_hash, result_status)
      VALUES (v_creator, p_idempotency_key, v_hash, 'pending')
      ON CONFLICT (creator_user_id, idempotency_key) DO NOTHING;
      IF FOUND THEN
        v_req := NULL;
      ELSE
        SELECT * INTO v_req
        FROM public.company_creation_requests
        WHERE creator_user_id = v_creator AND idempotency_key = p_idempotency_key
        FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'idempotency reservation lost; retry' USING ERRCODE = '40001';
        END IF;
      END IF;
    END IF;
    IF v_req IS NOT NULL AND v_req.request_hash <> v_hash THEN
      RAISE EXCEPTION 'idempotency key reused with a different payload' USING ERRCODE = '23505';
    END IF;
    IF v_req IS NOT NULL AND v_req.result_company_id IS NOT NULL THEN
      RETURN QUERY SELECT v_req.result_company_id, true;
      RETURN;
    END IF;
    -- A committed request row without a result is unreachable in normal
    -- operation (result is stored in the same transaction); fall through
    -- and complete it rather than failing the retry.
  END IF;
  INSERT INTO public.companies(name_ar, name_en, currency)
  VALUES (p_name_ar, p_name_en, p_currency)
  RETURNING id INTO v_company_id;
  UPDATE public.company_creation_requests
  SET result_company_id = v_company_id,
      result_status = 'created',
      result_body = jsonb_build_object(
        'id', v_company_id, 'name_ar', p_name_ar, 'name_en', p_name_en, 'currency', p_currency)
  WHERE creator_user_id = v_creator AND idempotency_key = p_idempotency_key;
  RETURN QUERY SELECT v_company_id, false;
  RETURN;
END $$;

-- ============================================================================
-- G. Audit identity enforcement (plan §4.5 (ح)): audit_insert_check.
-- ============================================================================
-- BEFORE INSERT, SECURITY INVOKER (deliberate: INVOKER preserves
-- current_user so the trigger can tell the three actors apart; a DEFINER
-- trigger would see the owner in every case and the distinction would be
-- lost). The trigger constrains ONLY the application roles: any other role
-- (owner, mq_ops) passes untouched — the append-only guarantee against the
-- owner is operational, not technical (the owner can disable triggers).
-- Three-way classification for mq_app / mq_server:
--   (a) user event: actor AND company both set, both equal to the verified
--       session identity. company.create additionally requires a live
--       bootstrap claim for that company in this transaction.
--   (b) system event (actor and company both NULL): application roles can
--       never write one (the named system list is enforced for mq_ops by
--       the audit_log_system POLICY, not here).
--   (c) anything else (exactly one of actor/company set): rejected.
CREATE OR REPLACE FUNCTION public.audit_insert_check()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('mq_app', 'mq_server') THEN
    RETURN NEW;
  END IF;
  IF NEW.actor_user_id IS NULL AND NEW.company_id IS NULL THEN
    RAISE EXCEPTION 'application roles cannot write system audit events' USING ERRCODE = '42501';
  END IF;
  IF NEW.actor_user_id IS NULL OR NEW.company_id IS NULL THEN
    RAISE EXCEPTION 'audit event must have both actor and company, or neither' USING ERRCODE = '42501';
  END IF;
  IF NEW.actor_user_id IS DISTINCT FROM public.verified_user_id()
     OR NEW.company_id IS DISTINCT FROM public.verified_company_id() THEN
    RAISE EXCEPTION 'audit event identity does not match the verified session' USING ERRCODE = '42501';
  END IF;
  -- v3: NESTED IFs, deliberately NOT one AND expression. In a single
  -- "action = 'company.create' AND NOT EXISTS (SELECT ... FROM
  -- bootstrap_claims)" expression, PostgreSQL may evaluate the EXISTS
  -- sublink eagerly — notably once PL/pgSQL switches to a generic plan
  -- after ~5 executions of this trigger per backend — and mq_app /
  -- mq_server hold no SELECT on bootstrap_claims, so EVERY later audit
  -- insert would fail 42501 on a long-lived server (found by the v3
  -- server integration: all audit-writing routes broke after the 6th
  -- trigger execution on each pooled backend). As a nested IF, the
  -- claim query is a separate statement that runs ONLY for
  -- company.create — which only the owner seed trigger writes (as
  -- owner, where the permission exists). A forged company.create from
  -- mq_app/mq_server still fails 42501 (permission denied on the
  -- EXISTS) — fail-closed, just with a different message.
  IF NEW.action = 'company.create' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.bootstrap_claims b
      WHERE b.company_id = NEW.company_id AND b.txid = pg_current_xact_id()
    ) THEN
      RAISE EXCEPTION 'company.create audit event requires a live bootstrap claim' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER audit_insert_check BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION public.audit_insert_check();

-- ============================================================================
-- H. Approved-document protection (M0 §9.4, D-17/D-26): allowed_transitions
-- + transition/freeze triggers, append-only ledgers, created_by enforcement.
-- ============================================================================
-- allowed_transitions: the general mechanism from M0 §9.4 (one row per
-- allowed transition; a trigger checks OLD -> NEW against it). The sets
-- below encode ONLY the transitions the current server code performs:
--   contracts: the API's forward-only rule (draft -> active -> closed;
--     draft -> closed directly is allowed by the API today and stays
--     allowed — forbidding it would change API behaviour without a user
--     decision). No "in progress" state exists in the database (M0 §15.3/7).
--   certificates: draft -> submitted (submit, freezes totals) ->
--     approved (approve) -> paid (pay); submitted -> draft is the reject
--     path (totals cleared). No "under review" / "partially collected" /
--     "closed" states exist (M0 §15.3/6).
--   expenses: pending -> approved / rejected / voided only. approved ->
--     voided is REJECTED here (the F1 conflict: an approved expense is
--     corrected by a reversal document in M1, never by flipping status).
--     This subsumes M1 0010 (expenses_approved_void_guard) for the direct
--     void path; when M1 starts, 0010 must be re-scoped (coexistence test
--     + any residual guard) — see the review package, §7.3.
-- No grants on this table except SELECT for mq_app / mq_server (the
-- trigger, which runs as the calling role, must read it). Writes are
-- owner-only; a new transition needs a new migration, never an edit here.
-- Restore: allowed_transitions is a SEEDED table — its content is fully
-- determined by this migration, never user data. scripts/backup.mjs v3
-- (format moqawel-backup-2) treats it as a reference table: restore
-- DELETEs then re-inserts the backed-up rows and verifies the digest,
-- so a migrated target restores with no manual step (v2 T35 had to
-- DELETE it by hand first — that workaround is removed in v3).
CREATE TABLE allowed_transitions (
  document_type text NOT NULL CHECK (document_type IN ('contract', 'payment_certificate', 'expense')),
  from_status text NOT NULL,
  to_status text NOT NULL,
  PRIMARY KEY (document_type, from_status, to_status)
);
INSERT INTO allowed_transitions(document_type, from_status, to_status) VALUES
  ('contract', 'draft', 'active'),
  ('contract', 'draft', 'closed'),
  ('contract', 'active', 'closed'),
  ('payment_certificate', 'draft', 'submitted'),
  ('payment_certificate', 'submitted', 'draft'),
  ('payment_certificate', 'submitted', 'approved'),
  ('payment_certificate', 'approved', 'paid'),
  ('expense', 'pending', 'approved'),
  ('expense', 'pending', 'rejected'),
  ('expense', 'pending', 'voided');

-- One BEFORE UPDATE OR DELETE trigger function for the three document
-- tables. Rules, in order:
--   DELETE of a frozen row (closed / paid / approved / rejected / voided):
--     rejected. DELETE of a draft/pending/submitted row: allowed (the
--     server never deletes these; this is an owner-maintenance path).
--   UPDATE that changes status: allowed only if the (from -> to) pair is
--     in allowed_transitions. Any other column may change in the same
--     statement (e.g. approve sets approved_by/approved_at together).
--   UPDATE that does not change status: rejected if the row is frozen
--     (a closed contract's title, an approved expense's fields, a paid
--     certificate's fields are immutable); allowed otherwise (e.g. editing
--     an active contract's title, a draft certificate's lines live in
--     certificate_lines, not here). v4.1 (M3): a SUBMITTED certificate's
--     totals are frozen too — the totals are set at submit time, and a
--     same-status edit could otherwise rewrite them with no audit.
--     Status-changing transitions OUT of submitted (reject -> draft,
--     approve -> approved) take the earlier branch and stay allowed;
--     DELETE of a submitted row stays allowed (see the DELETE branch).
-- The frozen set is the union over the three tables; each table's CHECK
-- makes the foreign states unreachable, so the union is exact per table.
-- Errors use 23514 (check_violation), the same code the stock trigger
-- uses; the companion server change maps these to 409 with the message.
CREATE OR REPLACE FUNCTION public.enforce_document_transition()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_doc text;
BEGIN
  IF TG_TABLE_NAME = 'contracts' THEN v_doc := 'contract';
  ELSIF TG_TABLE_NAME = 'payment_certificates' THEN v_doc := 'payment_certificate';
  ELSIF TG_TABLE_NAME = 'expenses' THEN v_doc := 'expense';
  ELSE RAISE EXCEPTION 'enforce_document_transition attached to an unexpected table: %', TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('closed', 'paid', 'approved', 'rejected', 'voided') THEN
      RAISE EXCEPTION 'cannot delete a % in status %', v_doc, OLD.status USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.allowed_transitions t
      WHERE t.document_type = v_doc
        AND t.from_status = OLD.status
        AND t.to_status = NEW.status
    ) THEN
      RAISE EXCEPTION 'forbidden % status transition: % -> %', v_doc, OLD.status, NEW.status USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('closed', 'paid', 'approved', 'rejected', 'voided', 'submitted') THEN
    RAISE EXCEPTION 'cannot modify a % in status %', v_doc, OLD.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER contracts_transition_guard BEFORE UPDATE OR DELETE ON contracts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_document_transition();
CREATE TRIGGER payment_certificates_transition_guard BEFORE UPDATE OR DELETE ON payment_certificates
  FOR EACH ROW EXECUTE FUNCTION public.enforce_document_transition();
CREATE TRIGGER expenses_transition_guard BEFORE UPDATE OR DELETE ON expenses
  FOR EACH ROW EXECUTE FUNCTION public.enforce_document_transition();

-- Append-only ledgers (M0 §9.4 "addition only"): the grants already deny
-- mq_app UPDATE/DELETE on these tables; the triggers add the same denial
-- for the owner path and for any future grant. Restore and setup-check
-- only INSERT, so they are unaffected.
CREATE OR REPLACE FUNCTION public.append_only_no_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '23514';
  RETURN NULL;
END $$;
CREATE TRIGGER custody_entries_append_only BEFORE UPDATE OR DELETE ON custody_entries
  FOR EACH ROW EXECUTE FUNCTION public.append_only_no_change();
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.append_only_no_change();

-- Closed-custody invariant (v4.1, M6 — DB enforcement of what was
-- server-side only): a closed custody must stay at zero balance and zero
-- owed. The three triggers below follow the enforce_created_by /
-- audit_insert_check precedent: SECURITY INVOKER, and they constrain
-- ONLY the application roles (mq_app / mq_server) — the owner is exempt
-- (restore, setup-check probes). Balance and owed are computed from the
-- ledger with the same formulas as the server (accounting.ts BAL/OWED):
--   balance = (issue - return entries) - (pending/approved non-holder
--     expenses); owed = greatest(0, approved holder-paid expenses -
--     reimburse entries).
--   * custodies close guard: only open -> closed, and only at zero
--     balance and zero owed; closed is terminal.
--   * custody_entries guard: no entry (any kind) into a closed custody.
--   * expenses guard: no status change on an expense of a closed
--     custody, EXCEPT approve (pending -> approved is balance-neutral:
--     both states count in BAL, so approving cannot move the balance).
-- The custody-row reads use FOR UPDATE, so a close and a concurrent
-- entry/expense change serialise on the custody row instead of racing
-- (the server already takes the row lock first on both paths; the
-- trigger makes the serialisation hold for direct SQL too).
CREATE OR REPLACE FUNCTION public.custody_closed_guard()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_balance numeric;
  v_owed numeric;
BEGIN
  IF current_user NOT IN ('mq_app', 'mq_server') THEN
    RETURN NEW;
  END IF;
  IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'a closed custody cannot change status' USING ERRCODE = '23514';
  END IF;
  -- open -> closed only, at zero balance and zero owed (ledger-computed).
  SELECT
    coalesce((SELECT sum(CASE kind WHEN 'issue' THEN amount WHEN 'return' THEN -amount ELSE 0 END) FROM public.custody_entries e WHERE e.custody_id = OLD.id), 0)
    - coalesce((SELECT sum(amount) FROM public.expenses x WHERE x.custody_id = OLD.id AND NOT x.paid_by_holder AND x.status IN ('pending', 'approved')), 0)
  INTO v_balance;
  SELECT greatest(0::numeric,
    coalesce((SELECT sum(amount) FROM public.expenses x WHERE x.custody_id = OLD.id AND x.paid_by_holder AND x.status = 'approved'), 0)
    - coalesce((SELECT sum(amount) FROM public.custody_entries e WHERE e.custody_id = OLD.id AND e.kind = 'reimburse'), 0))
  INTO v_owed;
  IF v_balance <> 0 OR v_owed <> 0 THEN
    RAISE EXCEPTION 'cannot close a custody with non-zero balance (%) or owed (%)', v_balance, v_owed USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER custodies_close_guard BEFORE UPDATE ON custodies
  FOR EACH ROW EXECUTE FUNCTION public.custody_closed_guard();

CREATE OR REPLACE FUNCTION public.custody_entry_closed_guard()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  IF current_user NOT IN ('mq_app', 'mq_server') THEN
    RETURN NEW;
  END IF;
  SELECT status INTO v_status FROM public.custodies WHERE id = NEW.custody_id FOR UPDATE;
  IF v_status = 'closed' THEN
    RAISE EXCEPTION 'cannot add entries to a closed custody' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER custody_entries_closed_guard BEFORE INSERT ON custody_entries
  FOR EACH ROW EXECUTE FUNCTION public.custody_entry_closed_guard();

CREATE OR REPLACE FUNCTION public.expense_closed_custody_guard()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  IF current_user NOT IN ('mq_app', 'mq_server') THEN
    RETURN NEW;
  END IF;
  IF OLD.custody_id IS NULL OR OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;
  -- Approving a pending expense of a closed custody is balance-neutral
  -- (pending and approved both count in the balance), so it stays
  -- allowed; every other status change would move the balance.
  IF NEW.status = 'approved' THEN
    RETURN NEW;
  END IF;
  SELECT status INTO v_status FROM public.custodies WHERE id = OLD.custody_id FOR UPDATE;
  IF v_status = 'closed' THEN
    RAISE EXCEPTION 'cannot change the status of an expense of a closed custody' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expenses_closed_custody_guard BEFORE UPDATE ON expenses
  FOR EACH ROW EXECUTE FUNCTION public.expense_closed_custody_guard();

-- created_by enforcement (M0 §9.3 loop 4, application-role scope): a tenant
-- insert may only record its own verified session user as created_by.
-- The server already does this on every path; the trigger makes forgery
-- impossible for mq_app / mq_server. Owner and maintenance inserts are
-- exempt (restore, setup-check probes, direct owner inserts).
CREATE OR REPLACE FUNCTION public.enforce_created_by()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('mq_app', 'mq_server') THEN
    RETURN NEW;
  END IF;
  IF NEW.created_by IS DISTINCT FROM public.verified_user_id() THEN
    RAISE EXCEPTION 'created_by must be the verified session user' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER projects_created_by BEFORE INSERT ON projects
  FOR EACH ROW EXECUTE FUNCTION public.enforce_created_by();
CREATE TRIGGER files_created_by BEFORE INSERT ON files
  FOR EACH ROW EXECUTE FUNCTION public.enforce_created_by();
CREATE TRIGGER contracts_created_by BEFORE INSERT ON contracts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_created_by();
CREATE TRIGGER payment_certificates_created_by BEFORE INSERT ON payment_certificates
  FOR EACH ROW EXECUTE FUNCTION public.enforce_created_by();
CREATE TRIGGER custodies_created_by BEFORE INSERT ON custodies
  FOR EACH ROW EXECUTE FUNCTION public.enforce_created_by();
CREATE TRIGGER custody_entries_created_by BEFORE INSERT ON custody_entries
  FOR EACH ROW EXECUTE FUNCTION public.enforce_created_by();
CREATE TRIGGER expenses_created_by BEFORE INSERT ON expenses
  FOR EACH ROW EXECUTE FUNCTION public.enforce_created_by();
CREATE TRIGGER warehouses_created_by BEFORE INSERT ON warehouses
  FOR EACH ROW EXECUTE FUNCTION public.enforce_created_by();
CREATE TRIGGER stock_items_created_by BEFORE INSERT ON stock_items
  FOR EACH ROW EXECUTE FUNCTION public.enforce_created_by();
CREATE TRIGGER stock_movements_created_by BEFORE INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.enforce_created_by();

-- chat_messages sender enforcement (v4.1, L3): enforce_created_by covers
-- the ten created_by tables, but chat_messages records its author in
-- sender_id, which was set only server-side. Same INVOKER / app-roles-only
-- precedent: the owner is exempt (restore, setup-check probes).
CREATE OR REPLACE FUNCTION public.enforce_chat_sender()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('mq_app', 'mq_server') THEN
    RETURN NEW;
  END IF;
  IF NEW.sender_id IS DISTINCT FROM public.verified_user_id() THEN
    RAISE EXCEPTION 'chat sender_id must be the verified session user' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER chat_messages_sender BEFORE INSERT ON chat_messages
  FOR EACH ROW EXECUTE FUNCTION public.enforce_chat_sender();

-- ============================================================================
-- I. G-DB4 (plan §7.2): validate expenses_no_self_approval.
-- ============================================================================
-- The constraint exists since 0007 but NOT VALID on old rows. Procedure:
-- count violating rows first and fail loudly (no automatic fix — each
-- violating row needs a documented owner decision). Live check on the test
-- database 2026-12-01: 0 violating rows (no expenses at all).
DO $$ DECLARE v_violations int; BEGIN
  SELECT count(*) INTO v_violations
  FROM expenses WHERE approved_by IS NOT NULL AND approved_by = created_by;
  IF v_violations > 0 THEN
    RAISE EXCEPTION 'expenses_no_self_approval: % violating row(s) (approved_by = created_by). Resolve each row by a documented owner decision before applying this migration.', v_violations;
  END IF;
END $$;
ALTER TABLE expenses DROP CONSTRAINT expenses_no_self_approval;
ALTER TABLE expenses ADD CONSTRAINT expenses_no_self_approval
  CHECK (approved_by IS NULL OR approved_by <> created_by);

-- ============================================================================
-- J. Certificate amounts (D-26): amounts are always non-negative.
-- ============================================================================
-- expenses.amount, custody_entries.amount and stock_movements.qty already
-- carry CHECK (> 0). payment_certificates gross/retention/advance/vat/total
-- had no check at all. These are computed totals, so 0 is legitimate
-- (e.g. retention 0 when retention_pct = 0): the check is >= 0, not > 0.
-- Live check on the test database 2026-12-01: 0 certificates, so this
-- validates trivially there; it is enforced for all future rows.
ALTER TABLE payment_certificates ADD CONSTRAINT payment_certificates_amounts_nonneg
  CHECK ((gross IS NULL OR gross >= 0)
  AND (retention IS NULL OR retention >= 0)
  AND (advance IS NULL OR advance >= 0)
  AND (vat IS NULL OR vat >= 0)
  AND (total IS NULL OR total >= 0));

-- ============================================================================
-- K. Grants.
-- ============================================================================
-- mq_app: minimal new grants for role management inside tenant transactions
-- (SELECT + INSERT + DELETE, deliberately NO UPDATE on the role tables;
-- role rows are replaced, never edited in place) and for the membership /
-- permission reads the tenant flow needs. audit_log grants are unchanged
-- (INSERT + USAGE). No grant on companies / users / sessions /
-- login_attempts / bootstrap_claims / company_creation_requests /
-- session_issuer_keys / schema_migrations.
GRANT SELECT, INSERT, DELETE ON company_roles TO mq_app;
GRANT SELECT, INSERT, DELETE ON role_permissions TO mq_app;
GRANT SELECT ON permissions TO mq_app;
GRANT SELECT ON memberships TO mq_app;
GRANT SELECT ON allowed_transitions TO mq_app;

-- mq_server: the application role. Reads the identity tables (but NEVER
-- sessions — sessions are function-only), writes memberships (member
-- add/update run as mq_server with a verified session context) and audit
-- rows, and records login attempts. No INSERT on companies (create_company
-- only), no INSERT on company_roles / role_permissions (the seed trigger
-- only), no EXECUTE on the seed functions, no DDL, no BYPASSRLS, no DELETE
-- anywhere, no access to schema_migrations, bootstrap_claims,
-- company_creation_requests or session_issuer_keys.
GRANT SELECT ON users, memberships, company_roles, role_permissions, permissions, companies, login_attempts TO mq_server;
GRANT SELECT ON audit_log TO mq_server;
GRANT SELECT ON allowed_transitions TO mq_server;
GRANT INSERT ON memberships, audit_log TO mq_server;
GRANT UPDATE ON memberships TO mq_server;
GRANT INSERT, UPDATE ON login_attempts TO mq_server;
GRANT USAGE ON SEQUENCE audit_log_id_seq, login_attempts_id_seq TO mq_server;

-- mq_ops: maintenance scripts only. INSERT + SELECT on audit_log and
-- nothing else.
GRANT INSERT ON audit_log TO mq_ops;
GRANT USAGE ON SEQUENCE audit_log_id_seq TO mq_ops;
GRANT SELECT ON audit_log TO mq_ops;

-- EXECUTE on the new functions. Default is PUBLIC, so revoke first.
-- verified_* (called from RLS policies and triggers as the calling role):
--   mq_app + mq_server. compute_session_proof / verified_session are
--   internal: they are only ever called from inside SECURITY DEFINER
--   functions (owner context), so they get NO grant to any application
--   role — granting them would hand mq_app an HMAC oracle.
REVOKE EXECUTE ON FUNCTION public.compute_session_proof(uuid, text, timestamptz, int) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.verified_session() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.verified_user_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verified_user_id() TO mq_app, mq_server;
REVOKE EXECUTE ON FUNCTION public.verified_company_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verified_company_id() TO mq_app, mq_server;
-- Session functions and create_company / lock: mq_server only.
REVOKE EXECUTE ON FUNCTION public.get_session_by_hash(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_session_by_hash(text) TO mq_server;
REVOKE EXECUTE ON FUNCTION public.create_session(text, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_session(text, uuid, timestamptz) TO mq_server;
REVOKE EXECUTE ON FUNCTION public.revoke_session_by_hash(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_session_by_hash(text) TO mq_server;
REVOKE EXECUTE ON FUNCTION public.revoke_other_sessions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_other_sessions(text) TO mq_server;
REVOKE EXECUTE ON FUNCTION public.set_session_company(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_session_company(text, uuid) TO mq_server;
REVOKE EXECUTE ON FUNCTION public.lock_active_membership() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lock_active_membership() TO mq_server;
REVOKE EXECUTE ON FUNCTION public.create_company(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_company(text, text, text, text) TO mq_server;
-- v3: user registration / password change — mq_server only (see §D).
-- No INSERT/UPDATE grant on users is given to any application role;
-- these two functions are the only write paths.
REVOKE EXECUTE ON FUNCTION public.register_user(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_user(text, text, text) TO mq_server;
REVOKE EXECUTE ON FUNCTION public.change_user_password(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.change_user_password(uuid, text) TO mq_server;
REVOKE EXECUTE ON FUNCTION public.list_my_companies() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_my_companies() TO mq_server;

-- Seed functions: no application role may call them directly any more.
-- The DEFINER seed trigger still calls them (it runs as the owner, and the
-- owner keeps implicit EXECUTE on its own functions). The old server's
-- explicit `select seed_company_roles(...)` ran as the owner too, so it
-- keeps working until the companion server change removes it (M-9).
REVOKE EXECUTE ON FUNCTION public.seed_company_roles(uuid) FROM PUBLIC, mq_app, mq_server;
REVOKE EXECUTE ON FUNCTION public.seed_contract_perms(uuid) FROM PUBLIC, mq_app, mq_server;
REVOKE EXECUTE ON FUNCTION public.seed_accounting_perms(uuid) FROM PUBLIC, mq_app, mq_server;
REVOKE EXECUTE ON FUNCTION public.seed_stock_perms(uuid) FROM PUBLIC, mq_app, mq_server;

-- Trigger functions: no role may call them directly either. A trigger
-- function is only ever invoked by its trigger, and PostgreSQL does NOT
-- check EXECUTE privilege on a trigger function when it fires through
-- the trigger — so revoking PUBLIC execute here cannot break trigger
-- firing, and it closes the last PUBLIC-executable application
-- functions (notably companies_seed_roles, which is SECURITY DEFINER).
-- Verified by probe 2026-12-01: after these seven revokes,
-- create_company (seed trigger), project insert (created_by trigger),
-- expense approve/regress (transition trigger), audit insert (audit
-- trigger) and custody insert all still work. Deliberately NOT revoked:
-- pgcrypto extension functions (pure, no database access; the
-- application calls gen_random_bytes() directly, and revoking PUBLIC
-- execute on extension functions would break it).
REVOKE EXECUTE ON FUNCTION public.append_only_no_change() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.audit_insert_check() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.audit_no_change() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.companies_seed_roles() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.enforce_created_by() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.enforce_document_transition() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.stock_no_negative() FROM PUBLIC;
-- v4.1: the lock-registry helper and the sessions trigger function are
-- closed the same way (EXECUTE revoked from PUBLIC, granted to nobody —
-- the helper is called only from inside DEFINER functions, and a trigger
-- function needs no EXECUTE privilege to fire). Same for the four new
-- INVOKER trigger functions (closed-custody guards, chat sender).
REVOKE EXECUTE ON FUNCTION public.m15_locked_txn_active() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.m15_sessions_locked_txn_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.custody_closed_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.custody_entry_closed_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.expense_closed_custody_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.enforce_chat_sender() FROM PUBLIC;

-- ============================================================================
-- K2. Sessions: defence-in-depth RLS (v4.1, L4 partial).
-- ============================================================================
-- ENABLE ROW LEVEL SECURITY on sessions with NO policy and WITHOUT FORCE.
-- No application role holds any privilege on sessions (function-only
-- access), so this changes no behaviour today: the owner bypasses RLS
-- without FORCE (all DEFINER session functions and restore read/write
-- as the owner), and a direct sessions read as mq_server still fails
-- 42501 on the missing grant before RLS is ever consulted. What it
-- buys: if a future grant ever exposes sessions by mistake, RLS with no
-- policy denies every row by default instead of silently opening the
-- table. (The companion L4 idea — narrow TO mq_server policies on
-- users / companies / login_attempts — was NOT adopted: a USING (true)
-- policy is vacuous, and any narrower predicate would encode a second
-- copy of the server's read rules; the §L grant matrix already pins
-- those grants exactly.)
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- M. cert:pay separation of duties (M1 §4.4.3, user-approved 2026-11-29;
-- v4.2 Worker 2 — closes the v4.1 H2 open decision).
-- ============================================================================
-- (a) The distinct cert:pay permission, in the catalog. Without this row
-- a custom role could never be granted cert:pay (server validPerms only
-- accepts catalog keys), and the roles page would not list it.
INSERT INTO permissions(key, description_ar) VALUES
 ('cert:pay','تنفيذ دفع المستخلص المعتمد')
ON CONFLICT (key) DO NOTHING;
-- (b) Correct the cert:approve description, which 0005 worded as
-- 'اعتماد المستخلص وتسجيل الدفع' — false once payment moves to cert:pay.
-- 0005 itself is untouched; this UPDATE is guarded on the old text so a
-- re-run (or an already-corrected catalog) is a no-op.
UPDATE permissions SET description_ar = 'اعتماد المستخلص'
WHERE key = 'cert:approve' AND description_ar = 'اعتماد المستخلص وتسجيل الدفع';
-- (c) Every role explicitly holding cert:approve at apply time also gets
-- cert:pay (approved M1 §4.4.3 sentence). On a fresh database this
-- inserts zero rows (only owner/admin hold cert:approve, through '*',
-- which already implies cert:pay); on a database with pre-existing
-- explicit cert:approve grants it propagates the permission as approved.
INSERT INTO role_permissions(company_id, role_key, permission)
SELECT company_id, role_key, 'cert:pay' FROM role_permissions
WHERE permission = 'cert:approve'
ON CONFLICT DO NOTHING;
-- (d) paid_by on payment_certificates: who executed the payment. Nullable
-- with no backfill (pre-existing paid rows keep NULL — no history is
-- invented), FK to users like approved_by / submitted_by. No new grant is
-- needed: mq_app already holds table-level UPDATE on payment_certificates
-- (0005), which covers the new column; the grants in §K are unchanged.
ALTER TABLE payment_certificates ADD COLUMN paid_by uuid REFERENCES users(id);
-- (e) Separation of duties at the database level: the payer must differ
-- from the approver of the same certificate. (v4.1 §7: the transition
-- trigger could not check this because the payer was never stored.)
ALTER TABLE payment_certificates ADD CONSTRAINT payment_certificates_paid_by_ne_approver
  CHECK (paid_by IS NULL OR approved_by IS NULL OR paid_by <> approved_by);
-- (f) A paid certificate must record its payer: status='paid' without
-- paid_by is no longer representable. This is the exact v4.1 gap (a
-- payment "recorded with a timestamp but no payer").
ALTER TABLE payment_certificates ADD CONSTRAINT payment_certificates_paid_needs_payer
  CHECK (status <> 'paid' OR paid_by IS NOT NULL);

-- ============================================================================
-- L. Self-checks: fail the migration (and roll it back) if any of these
-- invariants does not hold after the steps above.
-- ============================================================================
-- v2: the role checks cover ALL SIX attributes for each of the three
-- application roles (v1 checked only LOGIN / INHERIT / BYPASSRLS, and for
-- mq_app only two), plus the exact membership matrix with ADMIN / INHERIT
-- / SET options, plus EXECUTE grants on the new functions, plus zero
-- policies and zero application-role grants on the three owner-only
-- tables. The checks run inside the migration transaction, so any failure
-- rolls the whole migration back (nothing is left half-applied).
-- OWNER CARVE-OUT (explicit): the attributes of the database owner are
-- NEVER asserted here. On Neon, neondb_owner legitimately has
-- rolbypassrls=true and rolcreaterole=true; on a self-hosted database the
-- owner may be a superuser. Asserting owner attributes would fail the
-- migration on legitimate hosts. Only the three application roles are
-- asserted, and only the applying owner's membership in mq_app is
-- expected (from 0009; the migration prerequisites require applying as
-- the role that ran 0001-0009).
-- NEON QUIRK (documented, not asserted): on Neon, neondb_owner is a
-- member of mq_app through TWO grants (an internal cloud_admin grant,
-- which may carry ADMIN OPTION, and the 0009 grant WITH SET TRUE). The
-- checks below therefore assert the DISTINCT member set of mq_app and
-- the exact options of the mq_server row only — never the options of the
-- owner's rows.
DO $$ DECLARE
  v_members text[];
BEGIN
  -- L1. All six attributes, each role, exact expected values.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mq_server'
    AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolbypassrls
    AND NOT rolcreatedb AND NOT rolcreaterole) THEN
    RAISE EXCEPTION 'self-check failed: mq_server must be LOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mq_ops'
    AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolbypassrls
    AND NOT rolcreatedb AND NOT rolcreaterole) THEN
    RAISE EXCEPTION 'self-check failed: mq_ops must be LOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mq_app'
    AND NOT rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolbypassrls
    AND NOT rolcreatedb AND NOT rolcreaterole) THEN
    RAISE EXCEPTION 'self-check failed: mq_app must be NOLOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE';
  END IF;
  -- L2. Membership matrix (exact).
  -- mq_server is a member of mq_app exactly once, SET only (no ADMIN, no
  -- INHERIT). Any second row for the same pair (different grantor) fails.
  IF (SELECT count(*) FROM pg_auth_members
    WHERE roleid = to_regrole('mq_app') AND member = to_regrole('mq_server')) <> 1 THEN
    RAISE EXCEPTION 'self-check failed: mq_server must be a member of mq_app exactly once';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_auth_members
    WHERE roleid = to_regrole('mq_app') AND member = to_regrole('mq_server')
      AND NOT admin_option AND NOT inherit_option AND set_option) THEN
    RAISE EXCEPTION 'self-check failed: mq_server membership in mq_app must be SET only (no ADMIN, no INHERIT)';
  END IF;
  -- Members of mq_server / mq_ops: only the applying owner, and only with
  -- the automatic creator membership (ADMIN OPTION, no INHERIT, no SET).
  -- See Section A for the mechanism and why it is harmless. The check
  -- still fails loudly on any other member or any other option
  -- combination. Deliberately NOT revoked: the owner holds CREATEROLE and
  -- can grant membership in any non-superuser role anyway, so revoking
  -- the automatic row would add a failure-prone step and hide a standard
  -- PostgreSQL behaviour instead of pinning it. (Rejected alternative:
  -- REVOKE mq_server/mq_ops FROM current_user after CREATE ROLE.)
  IF EXISTS (SELECT 1 FROM pg_auth_members
    WHERE roleid IN (to_regrole('mq_server'), to_regrole('mq_ops'))
      AND NOT (member = current_user::regrole AND admin_option AND NOT inherit_option AND NOT set_option)) THEN
    RAISE EXCEPTION 'self-check failed: mq_server / mq_ops must have no members other than the applying owner with the automatic creator membership (ADMIN only)';
  END IF;
  -- mq_server is a member of nothing but mq_app; mq_ops and mq_app are
  -- members of nothing.
  IF EXISTS (SELECT 1 FROM pg_auth_members
    WHERE member = to_regrole('mq_server') AND roleid <> to_regrole('mq_app')) THEN
    RAISE EXCEPTION 'self-check failed: mq_server must not be a member of any role other than mq_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members
    WHERE member IN (to_regrole('mq_ops'), to_regrole('mq_app'))) THEN
    RAISE EXCEPTION 'self-check failed: mq_ops / mq_app must not be members of any role';
  END IF;
  -- Distinct members of mq_app are exactly {the applying owner, mq_server}.
  -- (The owner may appear in several rows via different grantors on Neon;
  -- the DISTINCT set is what is asserted.)
  SELECT array_agg(DISTINCT pg_get_userbyid(member) ORDER BY pg_get_userbyid(member)) INTO v_members
  FROM pg_auth_members WHERE roleid = to_regrole('mq_app');
  IF v_members IS DISTINCT FROM ARRAY[pg_get_userbyid(current_user::regrole), 'mq_server']::text[]
     AND v_members IS DISTINCT FROM ARRAY['mq_server', pg_get_userbyid(current_user::regrole)]::text[] THEN
    RAISE EXCEPTION 'self-check failed: members of mq_app must be exactly the applying owner and mq_server, found %', v_members;
  END IF;
  -- No ADMIN OPTION on any membership row where mq_server or mq_ops is the
  -- member or the role — EXCEPT the applying owner's automatic creator
  -- membership (ADMIN OPTION, no INHERIT, no SET; see Section A). That
  -- single shape is the only ADMIN row allowed. (Owner rows in mq_app are
  -- excluded: Neon's internal cloud_admin grant may carry ADMIN — see the
  -- quirk note above.)
  IF EXISTS (SELECT 1 FROM pg_auth_members
    WHERE (member IN (to_regrole('mq_server'), to_regrole('mq_ops'))
           OR roleid IN (to_regrole('mq_server'), to_regrole('mq_ops')))
      AND admin_option
      AND NOT (roleid IN (to_regrole('mq_server'), to_regrole('mq_ops'))
               AND member = current_user::regrole
               AND admin_option AND NOT inherit_option AND NOT set_option)) THEN
    RAISE EXCEPTION 'self-check failed: no ADMIN OPTION may exist on any mq_server / mq_ops membership except the owner automatic creator membership';
  END IF;
  -- L3. EXECUTE grants on the new functions (exact).
  IF NOT has_function_privilege('mq_app', 'public.verified_company_id()', 'EXECUTE')
     OR NOT has_function_privilege('mq_app', 'public.verified_user_id()', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.verified_company_id()', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.verified_user_id()', 'EXECUTE') THEN
    RAISE EXCEPTION 'self-check failed: verified_* must be EXECUTE-granted to mq_app and mq_server';
  END IF;
  IF has_function_privilege('mq_app', 'public.compute_session_proof(uuid, text, timestamptz, integer)', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.compute_session_proof(uuid, text, timestamptz, integer)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.verified_session()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.verified_session()', 'EXECUTE') THEN
    RAISE EXCEPTION 'self-check failed: compute_session_proof / verified_session must be granted to no application role';
  END IF;
  IF NOT has_function_privilege('mq_server', 'public.create_company(text, text, text, text)', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.lock_active_membership()', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.get_session_by_hash(text)', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.create_session(text, uuid, timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.revoke_session_by_hash(text)', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.revoke_other_sessions(text)', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.set_session_company(text, uuid)', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.register_user(text, text, text)', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.change_user_password(uuid, text)', 'EXECUTE')
     OR NOT has_function_privilege('mq_server', 'public.list_my_companies()', 'EXECUTE') THEN
    RAISE EXCEPTION 'self-check failed: session functions, create_company, lock_active_membership, register_user, change_user_password and list_my_companies must be EXECUTE-granted to mq_server';
  END IF;
  IF has_function_privilege('mq_app', 'public.create_company(text, text, text, text)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.lock_active_membership()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.get_session_by_hash(text)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.create_session(text, uuid, timestamptz)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.revoke_session_by_hash(text)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.revoke_other_sessions(text)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.set_session_company(text, uuid)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.register_user(text, text, text)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.change_user_password(uuid, text)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.list_my_companies()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.seed_company_roles(uuid)', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.seed_company_roles(uuid)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.seed_contract_perms(uuid)', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.seed_contract_perms(uuid)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.seed_accounting_perms(uuid)', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.seed_accounting_perms(uuid)', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.seed_stock_perms(uuid)', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.seed_stock_perms(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'self-check failed: seed functions and server-only functions must not be EXECUTE-granted to mq_app / mq_server';
  END IF;
  -- (v4.1, L2b) Trigger functions: no application role may execute any
  -- of them directly (they fire through their triggers, which needs no
  -- EXECUTE privilege). v4 asserted this only implicitly via the mq_ops
  -- enumeration below; mq_app / mq_server were never pinned.
  IF has_function_privilege('mq_app', 'public.append_only_no_change()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.append_only_no_change()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.audit_insert_check()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.audit_insert_check()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.audit_no_change()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.audit_no_change()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.companies_seed_roles()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.companies_seed_roles()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.enforce_created_by()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.enforce_created_by()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.enforce_document_transition()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.enforce_document_transition()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.stock_no_negative()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.stock_no_negative()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.m15_sessions_locked_txn_guard()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.m15_sessions_locked_txn_guard()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.custody_closed_guard()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.custody_closed_guard()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.custody_entry_closed_guard()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.custody_entry_closed_guard()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.expense_closed_custody_guard()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.expense_closed_custody_guard()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.enforce_chat_sender()', 'EXECUTE')
     OR has_function_privilege('mq_server', 'public.enforce_chat_sender()', 'EXECUTE') THEN
    RAISE EXCEPTION 'self-check failed: trigger functions must not be EXECUTE-granted to mq_app / mq_server';
  END IF;
  -- mq_ops holds EXECUTE on NO non-extension function in public. The
  -- only functions mq_ops can still execute are pgcrypto extension
  -- functions (pure, no database access; excluded here by the pg_depend
  -- extension-membership test) — the application calls gen_random_bytes()
  -- directly, so PUBLIC execute on extension functions must stay.
  -- Every application function (including the seven trigger functions,
  -- revoked from PUBLIC in Section K) must be closed to mq_ops.
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND has_function_privilege('mq_ops', p.oid, 'EXECUTE')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
          AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e')) THEN
    RAISE EXCEPTION 'self-check failed: mq_ops must hold EXECUTE on no non-extension function';
  END IF;
  -- L4. Owner-only tables: RLS enabled, zero policies, zero grants to any
  -- application role (no table or sequence privilege at all).
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public'
    AND tablename IN ('bootstrap_claims', 'company_creation_requests', 'session_issuer_keys')) <> 0 THEN
    RAISE EXCEPTION 'self-check failed: owner-only tables must have no policies';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema = 'public'
      AND table_name IN ('bootstrap_claims', 'company_creation_requests', 'session_issuer_keys')
      AND grantee IN ('mq_app', 'mq_server', 'mq_ops')) THEN
    RAISE EXCEPTION 'self-check failed: no application role may hold any grant on owner-only tables';
  END IF;
  -- (v4.1, L2d) mq_server holds DELETE on no table at all.
  IF EXISTS (SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema = 'public' AND grantee = 'mq_server' AND privilege_type = 'DELETE') THEN
    RAISE EXCEPTION 'self-check failed: mq_server must hold no DELETE grant';
  END IF;
  -- L5. Policies (unchanged from v1).
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public') <> 22 THEN
    RAISE EXCEPTION 'self-check failed: expected 22 policies, found %', (SELECT count(*) FROM pg_policies WHERE schemaname = 'public');
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE '%_tenant') <> 17 THEN
    RAISE EXCEPTION 'self-check failed: expected 17 *_tenant policies';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND (COALESCE(qual, '') LIKE '%app.company_id%' OR COALESCE(with_check, '') LIKE '%app.company_id%')
  ) THEN
    RAISE EXCEPTION 'self-check failed: a policy still references app.company_id';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'memberships' AND c.relrowsecurity AND NOT c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'self-check failed: memberships must have RLS without FORCE';
  END IF;
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN ('company_roles', 'role_permissions')
      AND c.relrowsecurity AND c.relforcerowsecurity) <> 2 THEN
    RAISE EXCEPTION 'self-check failed: company_roles / role_permissions must have FORCE RLS';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'audit_log' AND c.relrowsecurity AND NOT c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'self-check failed: audit_log must have RLS without FORCE';
  END IF;
  -- (v4.1, L2a) FORCE RLS on all 13 tenant tables (the owner is governed
  -- too on a NOBYPASSRLS host; v4 asserted FORCE only on company_roles
  -- / role_permissions and RLS-without-FORCE on memberships / audit_log).
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN ('projects','files','chat_messages','contracts','boq_items','payment_certificates','certificate_lines','custodies','custody_entries','expenses','warehouses','stock_items','stock_movements')
      AND c.relrowsecurity AND c.relforcerowsecurity) <> 13 THEN
    RAISE EXCEPTION 'self-check failed: all 13 tenant tables must have FORCE RLS';
  END IF;
  -- (v4.1, L4) sessions carries defence-in-depth RLS without FORCE.
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'sessions' AND c.relrowsecurity AND NOT c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'self-check failed: sessions must have RLS without FORCE';
  END IF;
  -- L5b (v3). audit_log_ops_select must be system-only BY SHAPE, not
  -- just by count: the mq_ops SELECT policy on audit_log must require
  -- NULL company AND NULL actor AND a named system action. A
  -- policy-count check alone (21 policies) would not catch a future
  -- widening back to USING (true) — the v1 hole.
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'audit_log'
      AND policyname = 'audit_log_ops_select' AND cmd = 'SELECT'
      AND 'mq_ops' = ANY(roles)
      AND qual LIKE '%company_id IS NULL%'
      AND qual LIKE '%actor_user_id IS NULL%'
      AND qual LIKE '%system.restore%'
  ) THEN
    RAISE EXCEPTION 'self-check failed: audit_log_ops_select must be system-only (NULL company, NULL actor, named system actions)';
  END IF;
  -- L6. Content invariants (unchanged from v1).
  -- (v3) The key-version-1 assertion below constrains APPLY time only:
  -- a restore regenerates the issuer key (backup.mjs v3) and the
  -- regenerated key need not be version 1 — restore-time key numbering
  -- is owned by the restore procedure, not by this check.
  -- (v4.1, L2c) allowed_transitions is pinned by EXACT SET, not count:
  -- a one-row substitution keeps count 10 (e.g. swapping in
  -- ('expense','approved','voided') would reopen F1). The string is in
  -- (document_type, from_status, to_status) order.
  IF (SELECT string_agg(document_type || '>' || from_status || '>' || to_status, ',' ORDER BY document_type, from_status, to_status) FROM allowed_transitions)
     IS DISTINCT FROM 'contract>active>closed,contract>draft>active,contract>draft>closed,expense>pending>approved,expense>pending>rejected,expense>pending>voided,payment_certificate>approved>paid,payment_certificate>draft>submitted,payment_certificate>submitted>approved,payment_certificate>submitted>draft' THEN
    RAISE EXCEPTION 'self-check failed: allowed_transitions must hold exactly the 10 seeded transitions';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM session_issuer_keys WHERE key_version = 1 AND retired_at IS NULL) THEN
    RAISE EXCEPTION 'self-check failed: session issuer key version 1 is missing';
  END IF;
  IF EXISTS (SELECT 1 FROM sessions WHERE revoked_at IS NULL AND proof IS NULL) THEN
    RAISE EXCEPTION 'self-check failed: a live session without a proof remains';
  END IF;
  IF EXISTS (SELECT 1 FROM bootstrap_claims) THEN
    RAISE EXCEPTION 'self-check failed: bootstrap_claims must be empty after the migration';
  END IF;
  -- (v4.2, Worker 2 — H2 cert:pay, §M) The permission, the payer column
  -- and both CHECKs must exist; the cert:approve description must no
  -- longer claim payment. These run inside the migration transaction, so
  -- a failure rolls the whole migration back.
  IF NOT EXISTS (SELECT 1 FROM permissions WHERE key = 'cert:pay') THEN
    RAISE EXCEPTION 'self-check failed: cert:pay must exist in permissions';
  END IF;
  IF EXISTS (SELECT 1 FROM permissions WHERE key = 'cert:approve' AND description_ar = 'اعتماد المستخلص وتسجيل الدفع') THEN
    RAISE EXCEPTION 'self-check failed: cert:approve must not claim payment in its description';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'payment_certificates' AND column_name = 'paid_by'
      AND is_nullable = 'YES' AND data_type = 'uuid') THEN
    RAISE EXCEPTION 'self-check failed: payment_certificates.paid_by must exist, nullable uuid';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_certificates_paid_by_ne_approver' AND contype = 'c') THEN
    RAISE EXCEPTION 'self-check failed: payment_certificates_paid_by_ne_approver CHECK is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_certificates_paid_needs_payer' AND contype = 'c') THEN
    RAISE EXCEPTION 'self-check failed: payment_certificates_paid_needs_payer CHECK is missing';
  END IF;
  -- (v4.1, D-V4-01; v4.2, D-V4-01-R1) Locked-transaction guard is the
  -- per-backend registry (pg_temp.m15_locked_txn) PLUS, since v4.2, a
  -- transaction-scoped advisory lock (class key 727273, per-transaction
  -- key), NOT the v4 GUC flag: lock_active_membership() arms both, the
  -- three guarded functions refuse while m15_locked_txn_active(), and
  -- the sessions trigger refuses direct row writes. Checked by source
  -- text (pg_get_functiondef) so a future edit that drops the guard
  -- fails the migration loudly instead of silently reopening T40 — and
  -- checked NEGATIVELY for the GUC, so the v4 flag can never come back
  -- unnoticed. NOTE: the temp table itself cannot be asserted at apply
  -- time (it is created lazily inside the lock function, per backend);
  -- runtime coverage is by the acceptance tests (T45-T83), which
  -- exercise the registry and the advisory layer on live backends.
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('lock_active_membership')
        AND pg_get_functiondef(p.oid) LIKE '%pg_temp.m15_locked_txn%') <> 1 THEN
    RAISE EXCEPTION 'self-check failed: lock_active_membership must arm the pg_temp.m15_locked_txn registry';
  END IF;
  -- (v4.2, D-V4-01-R1) the lock must ALSO take the transaction-scoped
  -- advisory lock (class key 727273, per-transaction key), and the helper
  -- must re-derive locked state from pg_locks under that class key.
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('lock_active_membership')
        AND pg_get_functiondef(p.oid) LIKE '%pg_advisory_xact_lock(727273%') <> 1 THEN
    RAISE EXCEPTION 'self-check failed: lock_active_membership must take the class-727273 advisory xact lock';
  END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('m15_locked_txn_active')
        AND pg_get_functiondef(p.oid) LIKE '%pg_locks%'
        AND pg_get_functiondef(p.oid) LIKE '%classid = 727273%') <> 1 THEN
    RAISE EXCEPTION 'self-check failed: m15_locked_txn_active() must re-derive the advisory lock from pg_locks (classid 727273)';
  END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('set_session_company', 'revoke_session_by_hash', 'revoke_other_sessions')
        AND pg_get_functiondef(p.oid) LIKE '%m15_locked_txn_active()%') <> 3 THEN
    RAISE EXCEPTION 'self-check failed: the three guarded session functions must call m15_locked_txn_active()';
  END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('m15_sessions_locked_txn_guard')
        AND pg_get_functiondef(p.oid) LIKE '%m15_locked_txn_active()%') <> 1 THEN
    RAISE EXCEPTION 'self-check failed: the sessions trigger function must call m15_locked_txn_active()';
  END IF;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN ('lock_active_membership', 'set_session_company', 'revoke_session_by_hash', 'revoke_other_sessions')
        AND pg_get_functiondef(p.oid) LIKE '%app.m15_locked_txn%') <> 0 THEN
    RAISE EXCEPTION 'self-check failed: no session function may reference the v4 GUC app.m15_locked_txn';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'sessions' AND t.tgname = 'm15_sessions_no_mutation_in_locked_txn') THEN
    RAISE EXCEPTION 'self-check failed: the sessions locked-transaction trigger is missing';
  END IF;
  IF has_function_privilege('mq_server', 'public.m15_locked_txn_active()', 'EXECUTE')
     OR has_function_privilege('mq_app', 'public.m15_locked_txn_active()', 'EXECUTE')
     OR EXISTS (SELECT 1 FROM information_schema.routine_privileges
       WHERE routine_schema = 'public' AND routine_name = 'm15_locked_txn_active' AND grantee = 'PUBLIC') THEN
    RAISE EXCEPTION 'self-check failed: m15_locked_txn_active() must be executable by no application role and not PUBLIC';
  END IF;
END $$;

-- End of 0010_m15_core.sql (proposed).
