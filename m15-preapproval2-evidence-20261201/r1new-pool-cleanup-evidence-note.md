# Proof 1 — R1-NEW pool cleanup: evidence note (Worker 1, 2026-12-01)

## Verdict

**Proven and fixed.** A session-level advisory lock 727273 left on a pooled
backend is now cleaned up by the server: the tainted backend is discarded
and the next guarded session operation succeeds on a fresh backend.
Pre-fix the proof test fails (R1N-2 403, R1N-5 401); post-fix it is 5/5.
Acceptance 91/91 and full suite 124/124 pass with the fix — the R1
protection itself is unchanged and intact.

**Test success is NOT approval of the migration or of approval #2.**

## What was wrong with the first reading (corrected during the work)

My first test draft assumed the victim was "the next tenant request"
(GET /api/projects). It is not. Verified against 0010 v4.2:
`m15_locked_txn_active()` is consulted ONLY by `set_session_company`,
`revoke_session_by_hash`, `revoke_other_sessions`, and the
`m15_sessions_no_mutation_in_locked_txn` trigger — i.e. by **switch,
logout, and change-password**. `lock_active_membership()` does NOT check
the guard, so ordinary tenant reads/writes succeed on a tainted backend
(proven: pre-fix, the 3 project-list requests after a taint returned 200
while the lock was still held). The corrected proof therefore switches
companies, logs out, and changes the password after a taint.

## Pre-fix behaviour, characterised precisely (probe log included)

- Switch / logout (`pool.query` paths): exactly **one** failure (403
  "مش عضو في الشركة دي"), then pg-pool destroys the errored backend
  (pid changes, lock gone) and the next attempt succeeds. Self-heals
  after one user-visible failure.
- Change-password (`runTx` path, `revoke_other_sessions` inside
  `serverTx`): fails **repeatedly** (401, 401, same pid, lock still
  held) because `runTx` releases the client healthy after ROLLBACK.
  This is the persistent failure the fix had to close.

## Mechanism chosen (committed to the test branch)

`apps/api/src/server.ts` — one probe, two call sites:

1. **`acquireCleanClient()`** (new): on every `runTx` checkout, before
   BEGIN, run
   `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype='advisory'
   AND pid=pg_backend_pid() AND granted AND classid=727273)`.
   Outside a transaction a 727273 lock can only be session-level
   (legitimate xact locks are released at COMMIT; M4/M5 use xact locks
   727271/727272, excluded by the classid filter). If tainted — or if
   the probe itself fails (fail-closed) — `release(err)` destroys the
   backend; retry on a fresh client, bounded at pool-max + 2 checkouts.
2. **`guardedQuery()`** (new): the same guarantee for the two bare-pool
   guarded calls, which never go through `runTx`: switch
   (`set_session_company`) and logout (`revoke_session_by_hash`).
   Plain `pool.query` stays for unguarded reads (session lookup, health,
   login): a tainted backend serving them is harmless, and the next
   guarded call probes anyway.
3. Cost: one cheap `pg_locks` probe per transaction / guarded call.

### Rejected alternatives (also documented in the code comment)

- **Release-time check only:** cannot cover taint introduced through
  `pool.query` checkouts or any path other than `runTx`; the guarantee
  must be enforced at the point of use (acquire), not at release.
- **DISCARD ALL / `pg_advisory_unlock_all()` on checkout:** DISCARD ALL
  is forbidden in this codebase, and unlocking would silently erase
  evidence instead of dropping a backend whose session state is
  untrusted.
- **Tracking taint in server code:** the taint source is arbitrary SQL
  outside the server, unobservable except by probing `pg_locks`.
- **Background sweeper:** racy — leaves a window where requests fail.
- **Doing nothing:** one taint fails the next guarded operation, and
  change-password fails repeatedly (see probe above).

## The test

File: `apps/api/tests/r1new-pool-cleanup.test.ts` (250 lines, 16,450
bytes, SHA-256 `29cbe0547a31375bb94da7b769629de25c8b0b8e886740f203029b2b58149bf4`,
git blob `6797ed709b0b18b7f85d58566a70bc1db763882d`).
App pool capped at `max: 1` so the tainted backend is guaranteed to be
the one the next request reuses. Embedded Postgres, port 54371,
migrations 0001–0009 + 0010 from `MQ_M15_MIGRATION` (SHA asserted).
Runs via `npm test` on the test branch (0010 is registered there).

- **R1N-1 control:** session-level 727273 lock survives a healthy pool
  release (same pid, lock still held); unlocked again at the end.
- **R1N-2 proof:** after a taint, switch C1→C2 (200), switch back
  (200), logout of a second token (200, token then 401); serving
  backend pid differs from the tainted pid and holds no 727273 lock.
- **R1N-3 no false positive:** healthy switches reuse the same backend
  (pid unchanged), no lock lingers after COMMIT.
- **R1N-4 legitimate xact locks:** 5 tenant requests + switch + switch
  back all 200; no lingering lock.
- **R1N-5 change-password:** after a taint, change-password 200, other
  session revoked (401), current session survives, login with the new
  password works; serving backend is fresh, no lock.

## Exact results

| Run | Command / env | Result |
|---|---|---|
| Proof, pre-fix (corrected test) | `node --import tsx --test apps/api/tests/r1new-pool-cleanup.test.ts`, `MQ_M15_MIGRATION=<v4.2 0010>`, SHA `b8c1a6a4…`, `TMPDIR=<workspace disk>` | **3/5** — R1N-2 FAIL (switch 403 "مش عضو في الشركة دي"), R1N-5 FAIL (change-password 401 "سجّل الدخول"); R1N-1/3/4 pass. Log: `r1new-prefix-3of5.log` |
| Proof, post-fix (final files) | same command | **5/5 PASS**, exit 0. Log: `r1new-postfix-5of5.log` |
| Acceptance v4.2 (temp copy, removed after) | `node --import tsx --test apps/api/tests/m15-core-acceptance.test.ts`, same env | **91/91 PASS**, exit 0. Log: `acceptance-91of91.log` |
| Full suite | `npm test`, same env | **124/124 PASS**, exit 0 (43 s). Baseline 119 + 5 new R1N tests = 124; v4.2's 210 was 119 + 91 acceptance (run inside that invocation) — acceptance here ran separately, so 124 + 91 = 215 executions, all green. Log: `full-suite-124of124.log` |

No new issue found in the server code beyond the R1-NEW gap itself.
Two environment notes (not code issues): (1) the service restarted
mid-work and `/home/hatch` reverted 2771→2770, which broke embedded
Postgres until `chmod o+x /home/hatch` was re-applied — the known
post-replacement test-env rule; (2) one full-suite invocation was cut
off by that restart (log `full-suite-final.log`, partial 80 ✔, no
failures) and was re-run clean afterwards (124/124).

## Commit pushed (test branch only)

- Repo: `esm134578-commits/moqawel-pro-preview`, branch `test`.
- Base verified before pushing: `2a92f6d35521479df404146515354116f8ccb261`
  (parent `9ef4058d…`); dry-run first, abort-on-mismatch at every step.
- New commit: **`f231e1cd6d2e7e4d62598d7b05b995fdc16cc331`**
  (tree `5882746c7c90a394b6d3d890f14439128e0cf4f1`), message
  "M1.5: R1-NEW pool cleanup — discard backends holding a session-level
  advisory lock 727273 (test branch only)".
- Files (2, no deletions): `apps/api/src/server.ts` (794 lines, 58,295
  bytes, SHA-256 `ffc1ee564e3f260b6682e5864054ea26d2b1914554bb84454f49d1e9569ecab1`,
  blob `874bb2b8b80890246d6ab67ecc116eaba9480432`) and
  `apps/api/tests/r1new-pool-cleanup.test.ts` (blob `6797ed70…` above).
  Blob SHAs verified against local `git hash-object`; ref, parent and
  tree re-verified after the update.
- Tree diff vs base: exactly those two files (plus mechanical parent
  directory tree SHAs). 0001–0009 blobs identical, 0010 blob identical.

## Hard-control confirmations

- 0010 SHA-256 still **`b8c1a6a45a1e5376baaa0dc2cc7f320959e3119ca8cf9860011b9da59a6ea7c8`**
  — verified from the GitHub blob itself (`8b1db754…`, 148,717 bytes)
  and from the v4.2 package file; byte-identical.
- 0001–0009 untouched (tree comparison); no 0010 in the working copy's
  `db/migrations/`; 0010 applied only to ephemeral embedded-Postgres
  test instances, never to any persistent database.
- Nothing deployed; Preview untouched; `main` still
  `d9671a9b8371a7e9c022564b5e33331545a0eac9`.
- Nothing uploaded to Google Drive or any service; no secrets in any
  file, log or report.
- Working copy clean of transient artefacts: no leftover temp test
  files, no `dist`, no acceptance-copy leftovers (the probe script was
  removed after use; its log is kept here).
- No M1 or accounting work; D-25/D-27/D-28 and accounts 1111/1106 not
  touched.

## Residual / open items (named)

- **R1N-OPEN-1 (availability only):** the probe adds one `pg_locks`
  query per transaction / guarded call. Negligible locally; not
  measured under production load (no production exists yet).
- **R1N-OPEN-2:** if every pooled backend were tainted at once, the
  first guarded call discards them one by one (bounded at pool-max + 2
  checkouts) before a fresh backend is created — a brief latency
  spike, not a failure. Not load-tested with a full tainted pool.
- **R1N-OPEN-3:** the fix cannot distinguish a *legitimate*
  session-level 727273 lock from a hostile one — but no legitimate code
  takes one (only xact locks), so any such lock is taint by definition.
  If future code ever takes a session-level 727273 lock deliberately,
  the probe would discard its backend on next checkout (safe, but
  wasteful) — that code must not exist.
- **R1N-OPEN-4:** E2E / mobile audit NOT RUN (browser work is out of
  scope for this proof); live Neon / Render NOT re-checked in this round.
- **R1N-OPEN-5:** the underlying threat (arbitrary SQL as `mq_server`
  with the exact key) is unchanged — the fix bounds its blast radius to
  zero user-visible failures instead of removing the capability, which
  no SQL-level fix can do (v4.2 P12).

## Files in this folder

- `r1new-pool-cleanup.test.ts` — the committed test file (copy).
- `r1new-postfix-5of5.log` — proof run post-fix.
- `r1new-prefix-3of5.log` — proof run pre-fix (reproduction).
- `acceptance-91of91.log` — v4.2 acceptance re-run.
- `full-suite-124of124.log` — full `npm test` re-run.
- `probe-prefixed-characterization.log` — probe of pre-fix switch vs
  change-password behaviour (one failure + self-heal vs repeat failure).
- `r1new-pool-cleanup-evidence-note.md` — this note.
