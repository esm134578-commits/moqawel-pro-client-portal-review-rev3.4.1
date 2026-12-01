# MOQAWEL PRO — M1.5 Core Review, Version 4.2 (FINAL)

**Document:** `moqawel-pro-M15-core-review-20261201-v4.2.md`
**Date:** 2026-12-01
**Status:** FINAL — for the user's decision. Nothing in this package is
approved, applied, or uploaded by virtue of passing tests.
**Scope:** final closure round on top of v4.1 (2026-12-01). TWO items are
closed in this round: (1) D-V4-01-R1, the `DISCARD TEMP` bypass of the
locked-transaction guard, is fixed at the foundation by a
transaction-scoped advisory lock re-derived from `pg_locks` (Worker 1);
(2) H2, the `cert:pay` separation of duties left open in v4.1, is
implemented end-to-end — migration §M, server change, tests, one
test-branch commit (Worker 2). A full security re-review of the ENTIRE
final migration was then done by the final worker (Worker 4, §4), the
acceptance file, the full suite, the guard suite and R-F4 were re-run
from the working copy, and the package was re-run from a fresh clean
copy (Worker 3). This document REPLACES the interim v4.2 draft
(Worker 1's draft + Worker 2's §9 addendum) entirely; the interim draft's
numbers for the migration (2403 lines, `f9edf707…`) and the test file
(2471 lines, `a8847774…`) are superseded by the final files below —
they described the package before Worker 2's §M additions.

## 0. Fingerprints — v4.2 package (FINAL)

Line counts are Python `split('\n')` (a file without a trailing newline
counts one more line than `wc -l`). SHA-256 via `sha256sum`. Every
fingerprint below was recomputed by the final worker from the files in
this folder.

| File | Lines | Bytes | SHA-256 |
|---|---|---|---|
| `0010_m15_core.sql` (v4.2, FINAL) | 2523 | 148717 | `b8c1a6a45a1e5376baaa0dc2cc7f320959e3119ca8cf9860011b9da59a6ea7c8` |
| `m15-core-acceptance.test.ts` (v4.2, FINAL) | 2618 | 204066 | `0c20f23ba974f151983b420f675ddf7991d86e253a3ad6f4c21b9a7ee133e4a2` |
| This review doc | — | — | (in the worker's report-back, not in MANIFEST) |
| `m15-v4.2-test-branch-patches.md` | — | — | (see MANIFEST.md) |
| `m15-v4.2-certpay-test-branch-patch.md` | 70 | 3349 | `7c30438a72a7b02ccca09aa4a47181586e1961c633978c96aa1277fde2b5cf50` |
| `r1-probe.mjs` (probe script, corrected) | 337 | 21188 | `8f8b26f76eebb7e560140b7277c2941ccc901627c0205bdc72cb5da88cac723a` |
| `r1-probe.log` (probe output, 48/48) | 143 | 8818 | `2be52362a72a7c93dc30ed48f1b9e8c09f7ce8b44fb9501034390f488a3c58b9` |
| `r1-probe-vxid-followup.mjs` | 38 | 2435 | `0243eaddedb4cbd35bd4ac737d56aaed19e409b91f401f6a3aa93940d0286453` |
| `r1-probe-vxid-followup.log` | 65 | 3016 | `b7e0489f935b799151f1700c0c8d8d096bbbf1e9ea67f0f79414d810a5a89f91` |
| `MANIFEST.md` | — | — | (no self-hash inside) |

Reference — v4.1 (DO NOT MODIFY; unchanged by this round; every file
re-verified by the final worker against its MANIFEST):

| File | Lines | Bytes | SHA-256 |
|---|---|---|---|
| v4.1 `0010_m15_core.sql` | 2245 | 129920 | `723dd342ff61eea6397fdd39a5d516db026212101e6af5b82f293076358301a1` |
| v4.1 `m15-core-acceptance.test.ts` | 2096 | 163590 | `aed7d56c70c605ecba4405172b2aa80a8f08468c35b6171d2b6f7dbc7e7a1182` |
| v4.1 review doc | 1147 | 65633 | `049410eb6970be6ce95582edbe8d0391938b327eeaf0eb051029e79f13a90fc9` |
| v4.1 patches doc | 62 | 3018 | `4c16f9cc420a30008e0333d98dbdfe3bd012d7859ae58a420f2c7f42cb66232f` |
| v4.1 MANIFEST.md | 31 | 1507 | `d424c91b59489f156605a78afaded665b413742860b0707a62d6a2489afd5e9f` |

Test-branch commit made in this round (app repo only — no migration
file, no 0001–0009 change, main untouched):

| Commit | Parent | Files |
|---|---|---|
| `9ef4058d52334cc3b0f86478e6c46e945cda9fc3` | `1228c06989caa9a2b2a3a56906eabf1e93bb6858` | `apps/api/src/contracts.ts`, `apps/api/tests/contracts.test.ts`, `docs/API.md` |

Blob SHAs verified against local `git hash-object` before the push and
re-verified by the final worker after it: contracts.ts
`e10033e5b3766524022ccbb7052ef31cd36c8f72`, contracts.test.ts
`67efeaa5fc7db3c54497f1bc8a89d7fab52fe814`, docs/API.md
`b80eecefdcc5e6996328ac45fb05bb515ec588cf`. Ref verified after the
update; commit object and tree re-verified through the GitHub API
(tree `538a13130d28752089f2b2a49b7c49fda98aef33`). Full commit list in
`m15-v4.2-test-branch-patches.md`. The v4.1 commit `1228c069` stands
unchanged beneath it (server.ts blob `1193d028…`,
server-integration.test.ts blob `8dc2d6b3…` — re-verified by the final
worker against the working copy).

## 1. Executive summary

v4.2 closes the two open items v4.1 left standing. D-V4-01-R1 is
closed by fixing the guard's foundation: the lock state no longer
rests on a table the same transaction can drop — it is re-derived from
the lock manager's own state (`pg_locks`), which no SQL `mq_server`
can run inside the transaction can forge or clear. H2 is closed by
implementing the approved M1 §4.4.3 separation: payment is a distinct
permission (`cert:pay`), a distinct route check, and a recorded payer
(`paid_by`) that the database itself constrains to differ from the
approver and to be present on every paid certificate.

**Results (all from actual runs; every number below traces to a run
by Worker 1, 2, 3, or the final worker — §7 and §11):**

| Suite | Result | Run by |
|---|---|---|
| v4.2 acceptance file (T01–T91) | **91/91 PASS**, 0 fail, 0 skipped | Workers 1+2, 3 (clean copy), 4 (working copy, 69.1 s) |
| Full suite incl. acceptance copy (15 files) | **210/210 PASS**, 0 fail, 0 skipped | Workers 1+2, 3 (clean copy), 4 (working copy, 95.2 s) |
| db-url-guard suite | **104/104 PASS**, 0 fail | Workers 1+2, 3 (clean copy), 4 (175 ms) |
| Probe battery (PG 18.7) | **48/48 PASS** (+ vxid follow-up) | Worker 1 (scripts + logs in this package) |
| Discrimination vs v4.1 | 76 pass / 15 fail, all for the right reasons (§6) | Worker 4 (91-test file); Worker 1 (77/6 on the 83-test file) |
| R-F4 (kill SIGKILL mid-restore) | **PASS** — dedicated `backup.test.ts` run + in the full suite (§7.4) | Workers 3 (clean copy) and 4 (working copy) |
| Clean-copy run | **PASS** — source commit `9ef4058d`, fresh `npm ci`, 91/91 + 210/210 + 104/104 (§7.5) | Worker 3 |
| E2E / mobile audit (browser) | **NOT RUN** (§7.6) | — |
| Live Neon / Render | **NOT RUN** in v4.2 (§7.6) | — |

210 reconciles exactly: baseline 118 (14 committed files, per-file
counts in §7.2) + acceptance 91 + new M5 server-integration test 1 =
210. (v4.1 was 193 = 118 + 74 + 1.)

**What changed vs v4.1 (precise diff in §8):**

1. **D-V4-01-R1 CLOSED** — advisory xact lock as the primary
   unforgeable source + `pg_locks` re-derivation (§2).
2. **T56 REWRITTEN** — its v4.1 expectation (DISCARD TEMP bypasses) is
   superseded by the fix (§5.1). It is the ONLY v4.1 test whose
   expectation changed.
3. **New tests T75–T83** (R1 adversarial) and **T84–T91** (cert:pay)
   (§5.2, §5.3). T57 unchanged; T01–T55 and T58–T74 unchanged and
   green except two one-line updates (T08, T10) that add `paid_by` to
   a paid-update the new CHECK requires.
4. **§L self-checks extended** — the migration now asserts at apply
   time that the lock takes the class-727273 advisory lock, that the
   helper re-derives it from `pg_locks`, and the whole §M (catalog,
   description, column, both CHECKs) (§2, §3).
5. **H2 CLOSED** — migration §M + test-branch commit `9ef4058d` (§3).
6. **Full security re-review of the entire final migration** (§4) —
   no new defect found; one verified limitation documented (§4.10,
   no code fix — see the reasoning there).

**Known residuals and open items (not hidden):**

- **R1-NEW (named, §2.4):** a session-level advisory lock with class
  key 727273, deliberately taken on a pooled backend, makes the guard
  refuse switches/revokes on that backend until it is released —
  fail-closed false positive, availability-only, one backend. It can
  never produce a bypass.
- **§M(c) propagation is migration-time only, and is subject to the
  documented R-06 prerequisite (§3.4, §4.10):** a role granted
  `cert:approve` after the migration does not auto-gain `cert:pay`;
  and on a NOBYPASSRLS owner the propagation silently inserts zero
  rows (the §L checks cannot detect that, because they read through
  the same policy). The deployment targets are Neon BYPASSRLS owners.
- **A-20 unchanged:** theft of a valid session fingerprint still works.
- **R-07 unchanged:** the migration owner is trusted; `TRUNCATE` on
  `sessions` is not trigger-protected and no app role holds it.
- **Pay-twice is refused, not deduplicated** (§3.5): no idempotency
  key on the pay endpoint; a retry after a successful pay gets HTTP
  409 (DB 23514). Current behaviour, documented, not a new rule.
- **`GET /api/certificates/:id` does not expose `paid_by`** (§3.3):
  the payer is verifiable in the DB and named in the `cert.pay`
  audit entry.
- **Not verified live:** no run on Neon/Render; no performance
  measurement on realistic sizes; no browser E2E/mobile audit.

## 2. The R1 root fix

### 2.1 The defect (v4.1, restated)

v4.1's guard was a temp-table registry `pg_temp.m15_locked_txn`,
armed by `lock_active_membership()`, read by `m15_locked_txn_active()`.
`DISCARD TEMP` inside a locked transaction SUCCEEDS on PG 18, drops
the registry table, and the guard is bypassed thereafter — because the
guard's only source of truth was a table the same transaction could
drop. Reaching `DISCARD TEMP` needs arbitrary SQL as `mq_server`
inside a tenant transaction, but the user explicitly required FIXING
THE PROTECTION'S FOUNDATION, not adding a test that blocks it.

### 2.2 The chosen mechanism

Three layers, OR-combined in `m15_locked_txn_active()` (refuse if ANY
says locked):

1. **PRIMARY (new): transaction-scoped advisory lock.** Taken by
   `lock_active_membership()` (SECURITY DEFINER) after the two `FOR
   SHARE` pins succeed and after the registry row is inserted
   (migration line 1158):
   `PERFORM pg_advisory_xact_lock(727273, hashtext('m15:lock:' ||
   pg_current_xact_id()::text))`. Class key **727273** is new (M4 uses
   727271, M5 uses 727272). The key is **per-transaction** (derived
   from the current xid): a fixed key would make a second backend's
   `lock()` block behind the first, and a per-session key would
   serialize concurrent same-session transactions — per-xid keys never
   collide across concurrent transactions (probe P19). A 32-bit hash
   collision between two concurrent xids is possible in principle
   (~2^-32 per pair) and would only cause a wait up to `lock_timeout`,
   never a bypass. A same-transaction re-take succeeds immediately
   (double lock, T58).
2. **Re-derivation from `pg_locks` (new).** The helper checks
   (migration lines 1195–1199)
   `EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND pid
   = pg_backend_pid() AND granted AND classid = 727273)` — classid-only,
   NO `virtualtransaction` filter (see the P12 correction below). The
   lock is held by the lock manager, not by any table, GUC, or
   server-code discipline: it cannot be forged (there is no way to
   insert a `pg_locks` row), and it cannot be cleared inside the
   transaction (probes P01–P06). It dies exactly with the transaction
   (COMMIT/ROLLBACK) or with a rollback to a pre-lock savepoint — which
   also undoes the locked work (probe P07b, T57 semantics preserved).
3. **Temp-table registry + sessions trigger (kept from v4.1).** The
   registry row, the squat defence (`lock registry tampered`), and the
   `BEFORE UPDATE OR DELETE` trigger on `sessions` are unchanged; the
   trigger calls the same helper, so it now fires on the advisory layer
   too — even after `DISCARD TEMP` drops the registry (T82 proves it).

The helper still fails closed on a squatted registry (raises 42501),
and the check order is advisory-first, then the squat check, then the
registry row. (A squatted table with a live advisory lock cannot
occur: `lock()` fails closed before taking the advisory lock.)

The final worker re-verified the mechanism by reading the code
(migration lines 1140–1160 for the lock, 1185–1207 for the helper):
the classid logic is exactly as specified (727273 in the lock call,
`classid = 727273` in the `pg_locks` check, `pid = pg_backend_pid()`,
`granted`, `locktype = 'advisory'`); the OR-combination is
advisory-first `RETURN TRUE`, else the registry row; there is no
`virtualtransaction` filter anywhere in live code (the word occurs
only in comments, lines 304 and 1178); and the old GUC
`app.m15_locked_txn` occurs exactly 3 times in the migration — line
143 (the v4.0 changelog paragraph, a historical record) and §L lines
2507–2508 (the negative self-check: the LIKE pattern and its error
message, load-bearing) — and ZERO times in live code. `set_config`
occurs only in comments (lines 170, 328, 1116, 1118). `DISCARD`
occurs only in comments.

### 2.3 Probe evidence (PG 18.7, embedded-postgres)

Probe scripts and full output are in this package (`r1-probe.mjs`,
`r1-probe.log`, `r1-probe-vxid-followup.mjs`,
`r1-probe-vxid-followup.log`). Final battery: **48/48 PASS, 0 FAIL**.
Ports 54371–54378; `TMPDIR` on the workspace disk; `umask 022`. The
final worker read both logs in full and confirms the summary line
(`PROBE SUMMARY: 48 PASS, 0 FAIL`) and the verdicts below.

| Probe | What was tried (as `mq_server`, inside a transaction unless noted) | Outcome |
|---|---|---|
| P01 | Advisory xact lock + `DISCARD TEMP` | Lock survives (`pg_locks` n=1); vxid-filtered check also sees it; gone after COMMIT |
| P02 | + `DISCARD ALL` (under savepoint) | Fails 25001; lock survives |
| P03 | + `RESET ALL` | Lock survives |
| P04 | + `SET ROLE mq_app`, `RESET ROLE` | Lock survives both |
| P05 | + `pg_advisory_unlock_all()` | Lock survives (releases session-level locks only) |
| P06 | + `pg_advisory_unlock(727273, key)` | Lock survives; returns false |
| P07 | `ROLLBACK TO` pre-lock savepoint | Lock RELEASED (n=0) — with the registry row and the work |
| P08 | `ROLLBACK TO` post-lock savepoint | Lock KEPT (n=1) |
| P09 | `ROLLBACK` | Lock gone in the next txn |
| P10 | Fixed key, second backend | `try_lock` = false (would block) — fixed key rejected; different key = true |
| P19 | Per-xid key, two concurrent txns | Both take their lock, no blocking; same-txn re-take succeeds; guard check sees both |
| P11 | `pg_locks` visibility as `mq_server` | Own row visible; another backend's row visible too (no per-backend hiding) |
| P12 | Session-level lock row shape | `virtualtransaction` = acquiring txn's vxid, NOT NULL — see correction below |
| P13 | Current vxid via `virtualxid` lock row | Yields the vxid (`1/17`) |
| P14 | DEFINER fn owned by NOSUPERUSER `towner2` | Takes the xact lock AND sees it in `pg_locks` — works on a Neon-style owner |
| P15a | Permanent table `... ON COMMIT DELETE ROWS` | **Fails 42P16** — candidate (b) as specified is IMPOSSIBLE in PG |
| P15b–g | Permanent table: SELECT/INSERT/DELETE/DROP/TRUNCATE/LOCK TABLE as `mq_server` | All 42501 (privilege properties proved, not used) |
| P15h | `DISCARD TEMP` vs permanent table | Row intact (cannot touch it) |
| P15i | Row after COMMIT (no ON COMMIT) | Row SURVIVES — stale rows accumulate, a reaper would be required |
| P15j | Concurrent txns, different xids | Insert without blocking |
| P15k | `transactionid` lock liveness | Live txn holds one on its own xid; none after COMMIT (reaper predicate exists) |
| P16 | `CREATE TABLE` in `public` as `mq_server` | No CREATE privilege; fails 42501 (no squat possible) |
| P17 | `FOR SHARE` row pin in `pg_locks` | ZERO tuple rows (only the txn's own `transactionid` row) — no per-row signal |
| P18 | `DISCARD TEMP` vs temp registry | Drops it (v4.1 residual re-proved) |

**The P12 correction (honest, load-bearing).** The first probe round
tested two discriminators that turned out to be WRONG, and the
follow-up probe (`r1-probe-vxid-followup.mjs`) proved why:

- `virtualtransaction IS NOT NULL` does NOT distinguish xact locks
  from session-level locks: a session-level lock carries
  `virtualtransaction` = the acquiring transaction's vxid (P12b:
  `vtx=1/12`).
- `virtualtransaction = current vxid` does NOT distinguish them
  either: the follow-up probe shows `virtualtransaction` TRACKS the
  current vxid for a session-level lock across transactions (Q1 `1/3`,
  Q2 `1/4`, Q3 `1/5` — always equal to the backend's current vxid).
  Both the session-level lock (objid 555) and the xact lock (objid 556)
  show `virtualtransaction = 1/5` in the same transaction. The final
  worker read the follow-up log and confirms Q1–Q3 exactly as stated.

So the guard uses a **classid-only** check with no vxid filter. The
consequence is residual R1-NEW (§2.4): a session-level class-727273
lock is (fail-closed) seen as locked. The initial probe script
contained the two wrong discriminators as P12b/P12c verdicts; they
were corrected in place (the script in this package is the corrected
version) and the follow-up probe is kept as evidence. The first probe
run also caught two script bugs (a missing savepoint around
`DISCARD ALL`, fixed; a missing `GRANT mq_app TO mq_server` that the
real schema has in 0009, fixed) — both are probe-harness bugs, not
migration findings, and the final 48/48 run is clean.

**Probe incidents (environmental, not code):** two crashed probe runs
left orphaned postmasters (ports 54371, 54373); each was removed by
exact PID and its data dir deleted, never by a self-matching `pkill`.
No probe files remain in the working copy; the probe scripts and logs
are archived in this package.

### 2.4 Why a bypass is no longer possible — the security report

The guard's state now has two independent sources, and a switch or
revoke is refused while EITHER says locked. The argument is not "the
tests pass" — it is the structure of the mechanism, and every step
below was attempted in tests (not just described):

1. **The advisory layer has no writable surface.** `pg_locks` is a
   read-only view over the lock manager. There is no SQL statement
   that inserts, updates, or deletes a row in it (T77 attempts
   `DROP VIEW` / `DELETE FROM` / `TRUNCATE pg_locks` — all rejected).
   The lock itself is taken by the DEFINER lock function, inside the
   transaction, after the pins succeed; it is released only by the
   transaction ending (COMMIT/ROLLBACK) or by a rollback to a
   pre-lock savepoint (which also undoes the locked work — §2.5).
2. **Every primitive that could clear the old registry is proved
   inert against the advisory layer.** `DISCARD TEMP` succeeds and
   drops the registry — the switch is still refused (T56, T77, T82).
   `DISCARD ALL` fails 25001. `RESET ALL`, `RESET ROLE`,
   `SET [LOCAL] ROLE` leave the lock held (T75, T76, probes P03–P04).
   `pg_advisory_unlock_all()` and `pg_advisory_unlock()` with the
   real key release session-level locks only; the xact lock survives
   (T77, probes P05–P06). Forging or clearing the GUC changes nothing
   (T45–T47) — the GUC is not read anywhere in live code.
3. **Forging lock state only makes the guard refuse MORE.** Taking a
   class-727273 advisory lock directly (without any
   `lock_active_membership()` call) refuses a switch 42501 (T81).
   There is no input that turns the guard OFF: the helper returns
   TRUE on the advisory layer OR the registry row, and both sources
   are fail-closed (a squatted registry raises 42501; a missing
   registry table returns FALSE only when no advisory lock is held —
   and the advisory lock is held exactly when the transaction locked).
4. **The trigger is a second, independent enforcement point.** A
   DEFINER probe function that UPDATEs `sessions` with NO helper
   check is blocked 42501 with the guard message inside a locked
   transaction — even with the registry destroyed by `DISCARD TEMP`
   (T82) — because the trigger calls the same helper, which reads the
   advisory layer. A direct `UPDATE sessions` as `mq_server` is
   refused 42501 on the missing grant, row unchanged (T59).
5. **Cross-transaction and cross-connection behaviour is pinned.**
   Two locked transactions on different sessions do not block each
   other (T66); same-session concurrent locks do not block (T79,
   per-xid keys); a second connection's switch/revoke blocks behind
   the holder's pin and applies after COMMIT, or promptly after
   ROLLBACK (T51, T79); `lock_timeout` 300 ms still yields 55P03
   (T62, T79); no guard state leaks across COMMIT/ROLLBACK on a fresh
   or a reused pooled backend (T52, T53, T80).

**What remains (named, not hidden):**

- **R1-NEW:** a session-level advisory lock with class key 727273,
  deliberately taken on a pooled backend, makes the guard refuse
  switches/revokes on that backend until the session lock is released.
  Fail-closed false positive, availability-only, one backend; a
  refusal, never a bypass. Threat model: needs arbitrary SQL as
  `mq_server` with the exact class key; no legitimate code takes a
  session-level 727273 lock (M4/M5 take xact locks under 727271/727272,
  which the classid filter excludes — T81 proves it). No fix is
  available in SQL: `pg_locks` cannot distinguish the two levels (P12
  follow-up). If this ever matters operationally, the remedy is
  pool-level (drop the backend), not a guard change.
- **Savepoint release (T57 semantics, not a bypass):** `ROLLBACK TO`
  a pre-lock savepoint releases the advisory lock AND the registry row
  AND all the locked work (probe P07b). No sequence keeps locked work
  while shedding the lock. T57 asserts both halves and then re-locks
  in the same transaction and asserts the switch is refused again.
- **A-20 unchanged:** theft of a valid session fingerprint still
  works. The registry/advisory change does not touch session
  authentication.
- **R-07 unchanged:** the migration owner is trusted; `TRUNCATE` on
  `sessions` does not fire the trigger and no app role holds it.
- **Arbitrary SQL as `mq_server` still defeats far more (unchanged
  v4.1 threat model):** `mq_server` holds UPDATE on `memberships` and
  SELECT on `users`, so arbitrary SQL can make itself owner of any
  company directly, with no guard bypass needed. The guard defends
  the legitimate API against mistaken/confused code paths and role
  confusion — not arbitrary SQL.

### 2.5 Rejected alternatives (with probe evidence)

- **(a) Permanent registry table with `ON COMMIT DELETE ROWS`, as
  specified — IMPOSSIBLE.** `CREATE TABLE ... ON COMMIT DELETE ROWS`
  fails 42P16 (`ON COMMIT can only be used on temporary tables`,
  P15a). This kills candidate (b) exactly as specified; it is not a
  design choice but a PostgreSQL fact. Without `ON COMMIT` the rows
  survive COMMIT (P15i) and a reaper would be required; the reaper's
  liveness predicate exists (P15k: a live txn holds a `transactionid`
  lock on its own xid) but a wrong cleanup would fail OPEN, and the
  design forbids a background process — so no permanent registry is
  built. Its privilege properties were still proved (P15b–g: all
  42501; P15h `DISCARD TEMP` cannot touch it; P16 no CREATE on
  `public`, so it cannot be squatted) and are recorded here, not used.
- **(b) Re-deriving lock state from the locked session row —
  impossible without blocking.** Granted tuple locks do not appear in
  `pg_locks` (P17: zero tuple rows after `FOR SHARE`; the only row is
  the txn's own `transactionid` lock, which every txn holds). There is
  no non-blocking read of "this txn holds the pin".
- **(c) `pg_try_advisory_xact_lock` as a pure read — unusable.** It
  ACQUIRES the lock when not held, which is indistinguishable from
  already-held; a guard built on it would refuse everything.
- **(d) Belt-and-braces GUC — rejected.** `set_config` is executable
  by PUBLIC (the v4 defect): the GUC is bypassable by design, not by
  accident. Re-adding it would add a forgeable input and break T46.
  The GUC stays fully inert: 3 occurrences in the v4.2 migration —
  line 143 (the v4.0 changelog paragraph, a historical record) and §L
  (the negative self-check: the LIKE pattern and its error message,
  load-bearing). ZERO occurrences in live code.
- **(e) Fixed advisory key — rejected.** A second backend's `lock()`
  would block behind the first (P10a: `try_lock` false). The
  per-transaction key (P19) has no cross-backend blocking.
- **(f) `virtualtransaction`-filtered `pg_locks` check — rejected.**
  The follow-up probe proved the filter cannot discriminate the lock
  levels (§2.3, P12 correction). Classid-only is used instead.
- **(g) C extension / new role — not needed.** No extension or role
  change is required for the chosen mechanism; out of scope.

### 2.6 Server companion changes (R1)

None. No GUC references exist in `apps/api/src`, the lock call sites
(`lockStep`, `serverTxLocked`) are unchanged, and the `'lock registry
tampered'` unhealthy-release path is unchanged. No test-branch commit
was made for the R1 fix.

### 2.7 Lock / switch / revoke flow

```
BEGIN  (tenant transaction, mq_server backend, pooled connection)
  SET LOCAL app.session_token_hash = <hash>     -- trusted server only
  SET LOCAL lock_timeout = '5s'
  lock_active_membership()                      -- SECURITY DEFINER
    ├─ pin session row FOR SHARE               -- (1) session row
    ├─ pin actor membership row FOR SHARE      -- (2) membership row
    ├─ CREATE TEMP TABLE IF NOT EXISTS
    │    pg_temp.m15_locked_txn (...)           -- squat owner check:
    │    relowner must be the migration owner,  -- else 42501
    │    'lock registry tampered'               -- 'lock registry tampered'
    ├─ INSERT registry row (xid, hash)         -- ON CONFLICT DO NOTHING
    └─ pg_advisory_xact_lock(727273,
         hashtext('m15:lock:' || xid))         -- (3) advisory layer
  ... tenant work; verified_company_id() reads the pinned rows ...
  set_session_company / revoke_session_by_hash / revoke_other_sessions
    └─ m15_locked_txn_active()
         ├─ pg_locks: class-727273 advisory lock held by this backend?
         │    YES → 42501 'session switch/revoke forbidden inside
         │           a locked transaction'
         ├─ registry table squatted? → 42501 'lock registry tampered'
         └─ registry row for this xid? YES → 42501 (same message)
  direct UPDATE / DELETE on sessions (any path, incl. a DEFINER
  function that never calls the helper)
    └─ TRIGGER m15_sessions_no_mutation_in_locked_txn
         └─ same helper → same 42501 (fires on the advisory layer too,
            even after DISCARD TEMP drops the registry)
COMMIT / ROLLBACK
  ├─ registry row deleted (ON COMMIT DELETE ROWS)
  └─ advisory xact lock released (transaction-scoped)
  → plain switch/revoke on the same backend succeeds again (T52, T53)

Outside a locked transaction (switch / logout / change-password):
  no registry row, no advisory lock → helper returns FALSE → allowed.
```

## 3. H2 `cert:pay` separation of duties — CLOSED

The v4.1 open decision is implemented end-to-end in v4.2. The
approved basis is M1 §4.4.3 (user-approved 2026-11-29 ~21:00 EET):
approval and payment are two distinct endpoints/permissions; payment
is executed by a `cert:pay` holder; payment approval IS approval of
the certificate itself (no payment except for an approved certificate);
the payer must differ from that certificate's approver (server 403, on
the `contracts.ts:117` pattern); every payment is recorded in
`audit_log` (`cert.pay`) + `paid_at`.

### 3.1 What changed in the migration (v4.2 `0010_m15_core.sql`, §M, lines 2100–2141)

- (a) `cert:pay` added to the `permissions` catalog (`تنفيذ دفع المستخلص المعتمد`), so it can be granted to custom roles through the normal role-management path (`validPerms` only accepts catalog keys).
- (b) The `cert:approve` description (0005: `اعتماد المستخلص وتسجيل الدفع`) corrected to `اعتماد المستخلص` by an UPDATE guarded on the old text. 0005 itself is untouched.
- (c) Every role explicitly holding `cert:approve` at apply time also gets `cert:pay` (the approved sentence). On a fresh database this inserts **zero** rows: no seeded role holds `cert:approve` explicitly — owner/admin hold it through `*` (0004), and `*` already implies every permission including `cert:pay` (`hasPerm` checks `permission IN (perm, '*')`, `server.ts:99-101`). The T06/T29 exact count of 83 `role_permissions` rows per company is unchanged (re-asserted in T84). A custom role granted `cert:approve` after the migration does NOT auto-gain `cert:pay` — that is runtime role management (§3.4).
- (d) Nullable `paid_by uuid REFERENCES users(id)` on `payment_certificates`, no backfill (pre-existing paid rows keep NULL — no history invented), following the existing `approved_by`/`submitted_by` pattern. No new grant needed: `mq_app` already holds table-level UPDATE on the table (0005). The final worker verified the supporting facts in the base migrations: `permissions` PK is `key` (0004:3, so §M(a)'s `ON CONFLICT (key)` is valid); `role_permissions` PK is `(company_id, role_key, permission)` (0004:14-18, so §M(c)'s `ON CONFLICT DO NOTHING` is valid); `role_permissions.permission REFERENCES permissions(key)` (0004:15, so §M(a) must precede §M(c) — it does); `paid_by` does not exist in 0005 (it is added only by §M(d)).
- (e) Two CHECKs: `payment_certificates_paid_by_ne_approver` (`paid_by <> approved_by`) and `payment_certificates_paid_needs_payer` (`status='paid'` requires `paid_by NOT NULL` — the exact v4.1 gap: a payment "recorded with a timestamp but no payer" is no longer representable). The transition trigger is unchanged; the server's single UPDATE (status + `paid_at` + `paid_by`) satisfies both CHECKs.
- (f) §L self-checks extended: `cert:pay` in the catalog, the corrected `cert:approve` description, the `paid_by` column (nullable uuid), and both CHECKs — all fail the migration loudly (full rollback) if absent (migration lines 2436–2456, verified by the final worker by reading §L).
- Rejected alternatives (documented in §M): a trigger duplicating the server 403 (the CHECKs + server check suffice); `paid_by NOT NULL` (would fail on pre-existing paid rows and force an invented backfill); a DB payer≠approver rule without the column (impossible — the payer is stored nowhere on the row). No new certificate states; no payment workflow/cycle, accounting entries, or tax treatment — those stay in M1.

### 3.2 What changed in the server (test branch commit `9ef4058d`)

The final worker read the working-copy files (which byte-match the
pushed blobs, §0) and confirms:

- `apps/api/src/contracts.ts`: the `pay` move now requires `cert:pay` (was `cert:approve`); the move's SELECT also reads `approved_by`; new check `if (name === 'pay' && cert.approved_by === s.user_id) return bad(403, 'اللي اعتمد المستخلص مينفعش يدفعه بنفسه')`; the pay UPDATE sets `paid_at=now(), paid_by=$3` (the helper's existing `$3` plumbing, `paid_by` = the payer's user id). Order of checks: wrong state → 409 first (draft/submitted/paid cannot be paid), then payer≠approver → 403. The move's SELECT uses `FOR UPDATE` on the certificate row, so concurrent pay attempts serialise and the second sees `status='paid'` → 409. Approval-only flows are byte-for-byte unchanged in behaviour (approve/reject still use `cert:approve`; the submitter-cannot-approve check is untouched).
- `apps/api/tests/contracts.test.ts`: the workflow test now attempts every violation — pay by the approver (xo, who approved) → 403; pay by a `cert:approve`-only holder (acc) → 403; grant `cert:pay` to accountant, pay → 200 with `paid_by`/`paid_at` verified against the DB (`approved_by=xo`, `paid_by=acc`); pay twice → 409; pay of a draft certificate → 409; pay of a submitted certificate → 409; the `cert.pay` audit entry's actor is the payer (`محاسب`), not the approver.
- `docs/API.md`: the certificates row now lists `cert:submit / cert:approve / cert:pay` for pay.

### 3.3 M1.5 / M1 boundary — what was deliberately left to M1

No payment workflow, payment cycle, or operational/accounting details
of payment were built (M1 §4.4.3 says the cycle stays in M1). No
accounting entries, no tax treatment, no new roles, no new certificate
states. The submitter paying a certificate they submitted is allowed
(no rule against it — the only SoD rule is payer ≠ approver).
`GET /api/certificates/:id` does not expose `paid_by` (its
`certTotals` select lists columns explicitly); `paid_by` is verifiable
in the DB and the payer is named in the `cert.pay` audit entry.
D-25/D-27/D-28 and accounts 1111/1106 were not touched and are not
used anywhere in the migration (the only occurrences are comments
stating they are NOT used, migration lines 412 and 431).

### 3.4 Residuals (named, not hidden)

- **Migration-time-only propagation:** the §M(c) propagation applies
  only at migration time. A role granted `cert:approve` after the
  migration does not auto-gain `cert:pay`; granting it is a separate
  `company:manage` decision. This follows the approved sentence
  ("يحصل على `cert:pay` في الترحيل" — in the migration), but a future
  reader could expect it to be continuous — it is not. T91 proves the
  statement itself (verbatim, idempotent, cleanup back to exactly 83
  rows).
- **R-06 instance for §M(c) (§4.10):** on a NOBYPASSRLS owner the
  propagation silently inserts zero rows, because `role_permissions`
  carries FORCE RLS and the migration runs with no verified session.
  The deployment targets are Neon BYPASSRLS owners, where the
  propagation works (T91 proves it on a superuser owner). No
  in-migration fix exists; the operational remedy is to apply as a
  BYPASSRLS role or grant `cert:pay` manually. See §4.10 for the
  full reasoning.

### 3.5 Pay-twice / idempotency — observed behaviour (no new rule invented)

- **HTTP:** second `POST /api/certificates/:id/pay` → **409** (`الحالة الحالية للمستخلص مش بتسمح بالخطوة دي` — the move's from-state check fires before anything else; no second audit row, no change to `paid_at`/`paid_by`). Verified in `contracts.test.ts`.
- **DB:** a second pay is a same-status edit of a frozen row → **23514** (transition trigger), and a return to `approved` is a forbidden transition → **23514**. Verified in T90. There is no idempotency key on the pay endpoint (unlike company creation) — a retry after a successful pay is refused, not deduplicated; that is the current code's behaviour, documented here, not a new rule.

## 4. Full security review of the ENTIRE final v4.2 migration (Worker 4)

The final worker read the complete final migration file
(2523 lines) end to end, re-read the v4.1 review's §L checklist and
the migration's own §L self-checks as a checklist, and verified each
item by reading the SQL — not by trusting the self-checks. The server
code for the touched paths was also read (contracts.ts pay move,
server.ts lockStep/serverTxLocked/runTx, hasPerm). Outcome: **no new
defect found; no code change made in this round.** The checklist
below records every area, the evidence, and the verdict. The
acceptance run (91/91, §7.1) independently executes the §L
self-checks at apply time, so the checklist below is corroborated by
a live run, not only by reading.

### 4.1 S1 — Role separation (migration §A, §L L1/L2) — PASS

- Pre-flight (§A) fails loudly before creating or changing anything
  if a pre-existing `mq_app`/`mq_server`/`mq_ops` role has SUPERUSER,
  BYPASSRLS, CREATEDB or CREATEROLE, or if any membership involving
  them is outside the expected post-0010 state (cluster-scoped
  memberships are handled: the expected state after 0010 on a second
  database in the same cluster is accepted, anything beyond it is
  poison).
- `mq_server` / `mq_ops`: LOGIN, NOINHERIT, and §L asserts all six
  attributes exactly (LOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS,
  NOCREATEDB, NOCREATEROLE). `mq_app`: NOLOGIN, NOINHERIT, same six
  attributes asserted.
- Membership matrix asserted exactly by §L: `mq_server` is a member
  of `mq_app` exactly once, SET only (no ADMIN, no INHERIT);
  `mq_server` is a member of nothing else; `mq_ops` and `mq_app` are
  members of nothing; distinct members of `mq_app` are exactly the
  applying owner and `mq_server`; no ADMIN OPTION on any
  `mq_server`/`mq_ops` membership except the owner's automatic
  creator membership (ADMIN only, no INHERIT, no SET — PostgreSQL
  grants it automatically when a non-superuser CREATEROLE role
  creates a role; the owner gains nothing new from it since CREATEROLE
  already lets it grant membership in any non-superuser role).
- The database owner is deliberately NOT asserted (Neon's
  `neondb_owner` legitimately has BYPASSRLS + CREATEROLE) — a
  documented carve-out, not a gap; the owner is trusted (R-07).
- No BYPASSRLS/SUPERUSER/CREATEROLE for any application role,
  verified both by reading §A/§K/§L and by the passing §L run.

### 4.2 S2 — Function privileges, SECURITY DEFINER, search_path (migration §K, §L L3) — PASS

- Every one of the 25 `CREATE OR REPLACE FUNCTION` statements in the
  file carries `SET search_path = pg_catalog, public, pg_temp`
  (counted by the final worker: 25 functions, 25 fixed search_path
  lines). No function relies on the caller's search_path.
- `compute_session_proof` / `verified_session` are internal only:
  EXECUTE revoked from PUBLIC and granted to NO application role
  (granting them would hand `mq_app` an HMAC oracle). `verified_user_id`
  / `verified_company_id` are granted to `mq_app` + `mq_server` only
  (they are called from RLS policies and triggers as the calling
  role). The ten session/user/company functions are granted to
  `mq_server` only and carry the `session_user` + role-GUC guard
  (counted: exactly 10 guard occurrences, lines 745, 769, 802, 830,
  892, 947, 963, 988, 1072, 1465 — one per guarded function, none
  missing, none extra).
- Seed functions are revoked from PUBLIC, `mq_app`, `mq_server`.
  All twelve trigger functions (7 old + `m15_sessions_locked_txn_guard`
  + 3 custody guards + `enforce_chat_sender`) are revoked from PUBLIC
  and pinned by §L as not executable by `mq_app`/`mq_server`
  (trigger firing needs no EXECUTE privilege — verified by probe in
  v2 and re-proved by the passing suite). `mq_ops` holds EXECUTE on
  no non-extension function in `public` (§L, exhaustive enumeration
  excluding pgcrypto extension functions).
- `m15_locked_txn_active()` is revoked from PUBLIC and granted to
  nobody; §L asserts it is not executable by `mq_server`, `mq_app`,
  or PUBLIC. T60 proves it at runtime (42501 for both app roles;
  owner reads false outside a lock).
- The `companies_seed_roles` trigger function is SECURITY DEFINER
  without a `session_user` guard — correct by design: it is a trigger
  function, the caller is constrained by the INSERT grant on
  `companies` (which no application role holds), and it distinguishes
  server inserts from owner/maintenance inserts via
  `session_user = 'mq_server'` only to bind the creator. The
  `verified_*` functions carry no `session_user` guard — also correct
  by design: they are called from RLS policies and triggers as any
  role, and `verified_session` reads its input from the
  `app.session_token_hash` GUC (a bearer-token hash, not an identity
  claim — forging the hash only selects a different session row,
  whose proof must still verify).

### 4.3 S3 — Trusted session context (§B, §D) — PASS

- Proof: HMAC-SHA256 over the canonical input
  `user_id | token_hash | expires_at` (UTC, ISO with microseconds),
  keyed by a 32-byte key in `session_issuer_keys`; one definition
  (`compute_session_proof`), used by both issue and verify. The key
  table has RLS enabled with no policy (owner-only via DEFINER
  functions); key version 1 is seeded at apply; rotation keeps the
  old key valid for an overlap of 2x the session TTL.
- `verified_session()` fails closed on every bad input: missing/empty
  hash, revoked, expired, missing proof, unknown key version, proof
  mismatch — all yield NO ROW. It deliberately does NOT check
  membership (that belongs to `verified_company_id()` and to the
  lock). `verified_company_id()` additionally requires an active
  membership in the session's active company.
- All ten guarded functions check `session_user = 'mq_server'` AND
  the `role` GUC = `'none'` (v4.1 M1: the review's prescribed
  `current_user` form was proven wrong by probe — inside a DEFINER
  function `current_user` is always the owner; the role GUC is the
  discriminator that survives DEFINER). T68 proves the guard, not
  just the grant (temporary EXECUTE grants, revoked in `finally`).
- Pre-migration sessions are invalidated at apply (`UPDATE sessions
  SET revoked_at = now()`), with no backfill — a backfill would
  legitimise forged pre-migration rows.
- `create_session` / `revoke_other_sessions` share the per-user
  advisory xact lock (class 727271), so a login racing a revocation
  waits instead of escaping it (T70). `revoke_other_sessions`
  resolves the keeper through proof-verified `get_session_by_hash`
  (T71: revoked/expired/proof-tampered keeper → no-op).
- `app.company_id` is read by NO policy and by NO server code
  (final worker greps: migration occurrences are comments + the §L
  negative check only; server `apps/api/src/` has zero references).
  A forged `app.company_id` value has no effect whatsoever.
- `register_user` / `change_user_password` are DEFINER, `mq_server`
  only, guarded; hashing stays server-side (scrypt); the password
  change requires `verified_user_id() = p_user_id` (cannot change
  another user's password); the server verifies the old password
  first and revokes other sessions separately.

### 4.4 S4 — RLS and FORCE RLS and tenant policies (§E, §L L5) — PASS

- All 13 tenant tables carry FORCE RLS with a single policy each
  (`<table>_tenant`, `company_id = verified_company_id()` for USING
  and WITH CHECK). §L asserts FORCE on all 13 (count = 13) and the
  exact policy inventory: 22 policies total, 17 `*_tenant`, zero
  referencing `app.company_id`.
- `memberships`: RLS WITHOUT FORCE — load-bearing, because the
  DEFINER `verified_*` functions read it and FORCE would recurse
  (policy → function → memberships → policy) until stack-depth
  failure. `audit_log`: RLS WITHOUT FORCE, three policies (tenant TO
  `mq_app`/`mq_server`, system TO owner/`mq_ops` for named system
  events only, operator-select system-only BY SHAPE — T31 asserts the
  shape, not just the count). `company_roles` / `role_permissions`:
  FORCE RLS, tenant policy + bootstrap INSERT policy (owner only,
  live claim in this transaction) + `company_roles_bootstrap_select`
  (H1: the seed functions' EXISTS reads work on a NOBYPASSRLS owner;
  T06/T29 assert exactly 83 permission rows per company).
- `sessions`: RLS WITHOUT FORCE, no policy (v4.1 L4 partial) —
  defence in depth; app roles hold zero grants on `sessions`, so a
  direct read still fails 42501 on the grant before RLS is consulted
  (T15).
- Owner-only tables (`bootstrap_claims`, `company_creation_requests`,
  `session_issuer_keys`): RLS enabled, zero policies, zero grants to
  any application role (§L asserts all three).
- `mq_server` holds DELETE on no table at all (§L, exhaustive
  `information_schema.role_table_grants` check; T73 re-asserts it).

### 4.5 S5 — Bootstrap and company creation (§C, §F) — PASS

- `create_company()` is the only application entry point: DEFINER,
  `mq_server` only, guarded; verified creator; mandatory idempotency
  key; currency allow-list (EGP/SAR/USD/AED/KWD); canonical JSONB
  digest for the request hash (no ambiguous `'|'` join — T32);
  reserve-then-create with the L1 re-reserve fix for the vanished-row
  race (fixed by inspection; the race is not constructible
  deterministically — v4.1 §3.7); same key + same payload returns the
  stored result with `duplicate=true`; same key + different payload
  raises 23505 (server maps to 409). T38 proves concurrent
  same-key creation yields exactly one company.
- The seed trigger (`companies_seed_roles`, DEFINER) owns creation
  atomically: creates the claim bound to the verified creator, seeds
  the four role/permission sets, creates the owner's membership,
  re-reads the live claim and asserts the creator still matches,
  then writes the `company.create` audit row with that creator as
  actor, and deletes the claim (single-use). Owner/maintenance
  inserts seed roles only (no membership, no audit row).
- No INSERT grant on `companies` for any application role (§K); the
  seed functions are not directly callable by application roles (T07).
- `create_company` works end-to-end on a NOBYPASSRLS owner (T29,
  with the exact 83-row assertion) and a mid-bootstrap failure rolls
  everything back (T30).

### 4.6 S6 — Audit log and approved-document protection (§G, §H, §I, §J) — PASS

- `audit_insert_check` (INVOKER, deliberate — it must tell the three
  actors apart): application roles may write only user events (actor
  AND company both set, both equal to the verified session identity);
  system events (both NULL) are refused to application roles;
  mixed (exactly one set) is refused. `company.create` additionally
  requires a live bootstrap claim in this transaction, as a NESTED
  IF (not one AND expression — the eager-evaluation generic-plan
  failure is documented in §G and pinned by T43: 8 audit inserts on
  one backend all succeed). The owner exemption is deliberate and
  documented (restore inserts audit rows as the owner with only the
  seed trigger disabled; the owner can disable triggers anyway, so a
  trigger-based gate against the owner would be theatre — R-07).
- `audit_log` append-only for the owner path too
  (`audit_no_change` trigger, in addition to the grants denying
  UPDATE/DELETE to app roles). `mq_ops` reads system events only
  (NULL company AND NULL actor AND named action list — T31).
- `allowed_transitions` holds exactly the 10 seeded transitions,
  pinned by EXACT SET in §L (a one-row substitution keeps count 10,
  e.g. swapping in `('expense','approved','voided')` would reopen
  F1 — T73 re-asserts the exact string). The transition trigger
  enforces them and freezes same-status edits on closed/paid/
  approved/rejected/voided rows — and, since v4.1 M3, on submitted
  certificates (T69). Approved→voided is rejected (F1 closed;
  correction is by reversal document in M1, never by flipping
  status). No DELETE endpoint for projects exists (M1 §4.4.3:
  deletion replaced by archiving — a design position, not code in
  this round).
- `expenses_no_self_approval` is validated (not NOT VALID): the
  migration counts violating rows first and fails loudly (T11).
- Certificate amounts are non-negative (`>= 0`, since 0 is legitimate
  for retention/advance/vat) (T12). `created_by` is enforced on the
  10 tenant tables (T09) and `sender_id` on `chat_messages` (T74);
  the owner is exempt in both (restore, setup-check probes).
- Closed-custody zero-balance/zero-owed invariant is in the database
  (three INVOKER triggers, app-roles only, owner exempt, custody-row
  FOR UPDATE serialisation) mirroring the server formulas (T72).
  Append-only ledgers (`custody_entries`, `stock_movements`) are
  trigger-protected as well as grant-protected (T10).

### 4.7 S7 — Backup/restore, session-key rotation, old-session invalidation — PASS

- `session_issuer_keys` is EXCLUDED from backups (enforced by
  `scripts/backup.mjs` v3, format moqawel-backup-2: manifest
  `excluded_tables`, and restore refuses any old-format manifest
  containing a session key). On restore the key is regenerated in-DB
  (`gen_random_bytes`) and every pre-restore session is revoked in
  the same restore transaction; proofs issued under the old key can
  never verify again. The §B comment that claimed this in v2 while
  `backup.mjs` copied the table verbatim was false in practice (v2
  T35) and is corrected here by the companion-script fix, not by the
  comment alone.
- `allowed_transitions` is a seeded/reference table on restore
  (DELETE then re-insert with digest verification). T35 (round-trip),
  T36 (key rotation on restore; old sessions dead, new sessions
  work), T37 (exactly the 10 seeded transitions after restore) all
  pass.
- R-F4 (kill SIGKILL mid-restore while blocked on key rotation →
  target unmodified; retry succeeds with a fresh key) PASSES in
  `backup.test.ts`, standalone and in the full suite (§7.4). It lives
  in `backup.test.ts`, NOT in the acceptance file — the v4 MANIFEST
  wording was imprecise on this point (corrected in v4.1 §9.4).

### 4.8 S8 — The R1 advisory-lock mechanism — PASS (re-verified)

- Classid logic verified by reading the code (§2.2): lock call
  `pg_advisory_xact_lock(727273, hashtext('m15:lock:' ||
  pg_current_xact_id()::text))` (line 1158); helper check
  `locktype='advisory' AND pid=pg_backend_pid() AND granted AND
  classid=727273` (lines 1195–1199); no `virtualtransaction` filter
  in live code; OR-combination advisory-first, then squat check,
  then registry row.
- Class separation verified: 727271 appears only in `create_session`
  and `revoke_other_sessions` (lines 779, 871); 727272 appears only
  in migration comments and in `server.ts` (`serverTxLocked`, M5);
  727273 appears only in the lock and the helper. T81 proves the
  separation at runtime (a directly-taken 727273 lock refuses;
  727271/727272 locks do not trip the guard).
- No GUC dependency remains in live code (§2.2 greps). The §L
  self-checks for the advisory layer (lock contains
  `pg_advisory_xact_lock(727273`, helper contains `pg_locks` and
  `classid = 727273`) are asserted as tests in T83 and executed at
  apply time by §L itself — the final worker's own acceptance run
  (91/91) executes them.
- Residual R1-NEW is fail-closed and named (§2.4); savepoint
  semantics are T57 semantics, not a bypass (§2.4).

### 4.9 S9 — The cert:pay §M — PASS

- Permission in the catalog (a); `cert:approve` description corrected
  with the old-text guard (b); propagation (c) with the exact
  approved sentence; `paid_by` nullable uuid FK, no backfill (d);
  both CHECKs (e); §L self-checks (f). All verified by reading §M
  and §L, and by T84–T91 at runtime. The supporting base-migration
  facts (PKs, FK, `paid_by` absent from 0005) were verified by the
  final worker (§3.1).
- Server side verified by reading the working-copy files that match
  the pushed blobs (§3.2): `cert:pay` on the route, payer≠approver
  403 after the 409 state check, `paid_by=$3` = the payer, `FOR
  UPDATE` serialisation, audit entry under the payer.
- Boundary verified: no payment workflow/cycle, no accounting
  entries, no tax treatment, no new roles or states, no D-25/D-27/
  D-28 or 1111/1106 use (§3.3).

### 4.10 S10 — Alternative paths bypassing isolation or permissions — PASS, with one verified limitation documented

The final worker searched for alternative paths by reading the
grants (§K), the policies (§E), the function list, and the server's
data paths, and by running the adversarial suite (T45–T91). No
alternative path bypassing tenant isolation or permissions was
found. Two candidate surfaces were examined and cleared:

- **Direct table access as `mq_app`/`mq_server`:** the grant matrix
  (§K + §L) gives `mq_app` only SELECT/INSERT/DELETE on the role
  tables and SELECT on permissions/memberships/allowed_transitions;
  `mq_server` only the listed SELECTs, INSERT on memberships/
  audit_log, UPDATE on memberships, INSERT/UPDATE on
  `login_attempts`. No DELETE anywhere for `mq_server`; no grant on
  companies/users/sessions/login_attempts (read-only where listed)/
  bootstrap_claims/company_creation_requests/session_issuer_keys/
  schema_migrations. The server holds no direct `sessions` access
  (final worker grep: zero `FROM/INTO/UPDATE sessions` in
  `apps/api/src/`). Tenant reads go through RLS policies bound to
  `verified_company_id()`; writes go through DEFINER functions or
  the granted paths above.
- **`create_session` INSERT inside a locked transaction:** not
  covered by the sessions trigger (INSERT is not covered — only
  UPDATE/DELETE). This is out of scope, not a bypass: creating a NEW
  session cannot change the pinned session's company, and no server
  flow creates a session inside a locked transaction (v4.1 §11).

**Verified limitation (documented, no code fix — reasoning below):
§M(c) propagation on a NOBYPASSRLS owner.** The propagation
statement is an owner-path INSERT into `role_permissions`, a FORCE
RLS table. On a host whose owner lacks BYPASSRLS, the statement's
SELECT reads through the tenant policy (`company_id =
verified_company_id()`, NULL outside a session) and returns zero
rows, so it silently inserts nothing — and no §L check can detect
that, because any §L query on `role_permissions` reads through the
same policy and sees zero rows. This is a concrete instance of the
migration header's already-documented R-06 prerequisite ("The owner
SHOULD have BYPASSRLS… On a host whose owner lacks BYPASSRLS,
owner-path inserts into FORCE-RLS tables are policy-constrained").
Why no fix was made: (a) a §L check would pass vacuously on the
affected host and add nothing; (b) disabling RLS around the
statement would be a new security-posture mechanism introduced in
the final closure round without user direction; (c) making BYPASSRLS
mandatory would break the supported NOBYPASSRLS path (T21/T29).
The operational remedy is the documented one: apply as a BYPASSRLS
role, or grant `cert:pay` manually to explicit `cert:approve`
holders. The deployment targets (Neon Preview and test projects)
have BYPASSRLS owners, verified live 2026-12-01, and T91 proves the
propagation works where the prerequisite holds.

### 4.11 S11 — Server integration compatibility — PASS

The final worker read the touched server paths and confirmed
compatibility; the full suite (210/210, §7.2) executes them:

- **Login:** `create_session` (DEFINER, proof, M4 advisory lock);
  the server's `session()` reads via `get_session_by_hash`.
- **Signup:** `register_user` (no session required; invite gate and
  phone validation stay server-side in POST `/api/auth/signup`);
  duplicate phone → 23505 → 409. Signup-invites tests pass.
- **Company switch:** `set_session_company` (proof-verified keeper,
  active-membership check) — refused 42501 inside a locked
  transaction; works after COMMIT/ROLLBACK (T52, T53, T80).
- **Company creation:** `create_company` only + mandatory
  Idempotency-Key (T06, T29, T38).
- **Password change:** `change_user_password` (verified-user check)
  + `revoke_other_sessions` in the same `serverTx` (never locked —
  T63 re-runs the existing pin).
- **Pay:** `cert:pay` route + payer≠approver 403 + `paid_by` (§3.2);
  HTTP 403s/409s in `contracts.test.ts`.
- **Member PATCH (M5):** per-company advisory lock (727272) taken
  BEFORE `lockStep` pins the actor row + `runTx` deadlock retry
  (40P01, max 3, COMMIT failures never retried) — the row-lock form
  deadlocked (200/500) and was replaced in v4.1; the M5 test passes
  (3 concurrent-suspension rounds [200, 403] + sole-owner
  self-demotion 409 pin).
- **Lock/switch/revoke flows:** §2.7 diagram; `lockStep` /
  `serverTxLocked` release the pooled client as unhealthy on
  `'lock registry tampered'` (42501 preserved).

### 4.12 S12 — Migration hygiene — PASS

- Migrations 0001–0009 untouched (final worker: working-copy blob
  SHAs match the test-branch HEAD tree exactly, §11; no 0010 file
  in `db/migrations/`).
- No top-level BEGIN/COMMIT in the migration (all `BEGIN` lines are
  function bodies); `migrate.mjs` runs the whole file in a single
  transaction, so a failed apply rolls back cleanly (T20 proves a
  broken 0010 applies atomically — nothing left behind).
- No passwords are set in the file; `mq_server`/`mq_ops` passwords
  are set out-of-band by the operator.
- No accounting migration (no 1109/1110/2109/1111/1106, no
  `financial_documents`, no reversal tables); no new document states;
  no M1 work started.
- The migration is numbered 0010, so the M1 migrations documented
  as 0010–0015 shift by +1 (0011–0016) — a numbering-only impact on
  M1 documents; no M1 document is changed by this file.

### 4.13 S13 — Rejected / declined items carried from v4.1 — unchanged

- **L7 (strip `sessions.token_hash` at backup time) — DECLINED for
  v4.1, unchanged:** token hashes live in operator-held backup files
  — the same trust boundary as the DB dump, which also contains
  password hashes. Stripping alone adds little and would require a
  backup-format bump + restore changes + a T35 rewrite. Note for a
  future backup-format round.
- **L12 (drop `pg_temp` from `search_path`) — DECLINED, unchanged:**
  `pg_temp` is last in `search_path`, so it cannot shadow
  `public`/`pg_catalog`; all registry references are `pg_temp`-
  qualified; removing it would churn every DEFINER function for no
  material gain.
- **L4 (narrow TO `mq_server` policies on users/companies/
  login_attempts) — NOT adopted, unchanged:** a `USING (true)`
  policy is vacuous and any narrower predicate would duplicate the
  server's read rules in SQL; the §L grant matrix already pins the
  privileges. Only the sessions-RLS half was adopted (K2).
- **L5 (`--allow-nonempty` hosted-check risk) — DOCUMENTED ONLY,
  unchanged:** the flag bypasses the empty-DB gate; the migration
  replaces all 13 tenant policies in one transaction; use it only on
  the intended Preview DB with traffic stopped.
- **L6/L8–L11 — Notes only, unchanged:** no actionable detail was
  included in the review handoff; nothing is invented here.

## 5. Adversarial tests T45–T91 — actual results (v4.2 migration)

All PASS on the v4.2 migration (acceptance run 91/91, §7.1). New
helpers: `lockOn(c, hash)` (BEGIN + hash + lock_timeout + lock),
`refusedSwitch(c, hash, company, msg=true)` (SAVEPOINT + rejectsWith
42501 + guard-message assertion + ROLLBACK TO sp), `GUARD_MSG` =
`'session switch/revoke forbidden inside a locked transaction'`.
Convention: expected-42501 assertions under a SAVEPOINT rolled back
immediately after (as T40/T44 do). `mq_server` connections unless
stated. T40/T44/T25/T26/T13/T28 bodies unchanged and green. T01–T44
are unchanged from v4.1 except the two one-line updates in T08 and
T10 (a paid-update now sets `paid_by`, as the new paid-needs-payer
CHECK requires — intent unchanged).

**Which tests discriminate vs v4.1, and which are regression pins:**
the discrimination run (§6) carries the evidence. T56/T77/T78/T81/
T82/T83 fail on v4.1 (the advisory layer is absent) and pass on v4.2
— they are the discriminators for the R1 fix. T84–T91 fail on v4.1
(§M is absent) and pass on v4.2 — they are the discriminators for
cert:pay. T08 fails on v4.1 only because it references the `paid_by`
column (42703) — it is a §M-dependence pin, not an R1 discriminator.
T75/T76/T79/T80 PASS on v4.1 too — expected and honest: they pin
behaviours the temp registry already provides (RESET/role games,
no-leak, second-connection timing, same-session locks). They are
regression pins for the new layer, not discriminators. **T57 does NOT
discriminate** (it passes on v4 and v4.1 too — it pins PG savepoint
semantics, not the registry; the v4.1 review corrected this claim
honestly and it is kept here as a semantics pin).

### 5.1 T56 rewritten — the ONLY v4.1 test whose expectation changed

v4.1 T56 asserted the verified behaviour that `DISCARD TEMP`
succeeds, drops the registry, and the switch SUCCEEDS (the residual).
That expectation is **genuinely superseded by the root fix**: in v4.2
`DISCARD TEMP` still succeeds and still drops the registry table, but
the switch afterwards is STILL refused 42501 with the guard message,
and the company is still A — because the advisory layer holds the
lock. The test asserts the registry is gone (`to_regclass` null) AND
the switch is refused, so it proves the ADVISORY layer (not the
registry) is holding the lock. The `DISCARD ALL` half is unchanged
(25001, lock survives). A future regression that drops the advisory
layer fails loudly here (the switch would succeed, as in v4.1).

T57 is UNCHANGED: the savepoint semantics are identical for the
advisory layer (probe P07b proves `ROLLBACK TO` a pre-lock savepoint
releases it with the work undone). T01–T55 and T58–T74 are unchanged
and green.

| Test | What it pins | Result |
|---|---|---|
| T45 | Forged/cleared GUC in a locked txn still refuses 42501 for EVERY value (`''`, `'0'`, `'false'`, `'2'`, `'no'`, RESET, SET TO DEFAULT); `verified_company_id()` still A; COMMIT; session still in A | PASS |
| T46 | Forged GUC `'1'` in an UNLOCKED txn does not block a switch → switch SUCCEEDS (proves the GUC is dead) | PASS |
| T47 | Session-level GUC poison does not leak to the next txn on the same pooled connection (txn1 set `'1'`, COMMIT; txn2 same client switches fine; switch back to A) | PASS |
| T48 | RESET ROLE after SET LOCAL ROLE `mq_app` cannot re-enable a switch in a locked txn → 42501 WITH the guard message; company still A | PASS |
| T49 | SET LOCAL ROLE `mq_app` then switch refused 42501 (EXECUTE denial; regression pin from T40b) | PASS |
| T50 | Session-level SET ROLE `mq_app` then RESET ROLE then switch refused 42501 with guard message | PASS |
| T51 | Second-connection switch/revoke block-then-apply: holder locked txn (A); second connection `lock_timeout` 5 s; attempt not settled after 700 ms; after holder COMMIT attempt completes; repeat with ROLLBACK → completes promptly (< 2 s) | PASS |
| T52 | Switch works after COMMIT and after ROLLBACK on the SAME pooled backend (locked txn → COMMIT, locked txn → ROLLBACK, plain switch after each succeeds; switch back to A) | PASS |
| T53 | Registry does not leak across sequential txns on one backend: locked txn → COMMIT; second locked txn same client → lock succeeds, guarded call refused 42501; after second COMMIT plain switch succeeds | PASS |
| T54 | Squatted temp table fails closed at lock time: fresh backend, as `mq_server` BEFORE any lock CREATE TEMP TABLE `pg_temp.m15_locked_txn` (attacker-shaped, pre-filled with a fake row) → `lock_active_membership()` → 42501 `'lock registry tampered'`; txn rolls back | PASS |
| T55 | Direct DELETE/DROP/TRUNCATE of the registry inside a locked txn each fail 42501 (own savepoints); subsequent `set_session_company` still 42501; company still A | PASS |
| T56 | **REWRITTEN** (see §5.1): DISCARD TEMP succeeds, registry gone, switch still refused 42501 with guard message; revoke paths refused too; DISCARD ALL fails 25001 and the lock survives | PASS |
| T57 | Savepoint sandwich: BEGIN; SAVEPOINT pre; lock; insert marker tenant row (a project) after the savepoint; ROLLBACK TO pre → marker row GONE (work undone); `set_session_company` in the same txn now allowed — assert BOTH; then re-lock in the same txn and assert switch refused 42501 again. **Does NOT discriminate v4/v4.1 — semantics pin** | PASS |
| T58 | Double lock in one txn is idempotent (no PK error); switch refused 42501 | PASS |
| T59 | Trigger blocks a `sessions` UPDATE bypassing the helper: test-only probe function (owner connection, dropped in cleanup) SECURITY DEFINER doing `UPDATE sessions SET active_company_id=…` with NO helper check → inside a locked txn 42501 with guard message; in an unlocked txn succeeds. Direct `UPDATE sessions` as `mq_server` in a locked txn → 42501 (grant denial), row unchanged | PASS |
| T60 | Helper not executable by app roles: as `mq_server` and `mq_app` (SET SESSION AUTHORIZATION from owner, T41-style) `SELECT public.m15_locked_txn_active()` → 42501 for both; as owner outside a locked txn returns false | PASS |
| T61 | Registry owned by migration owner: in a locked txn on a `mq_server` backend, `SELECT relowner FROM pg_class WHERE oid='pg_temp.m15_locked_txn'::regclass` → owner = migration owner, not `mq_server`; `SELECT * FROM pg_temp.m15_locked_txn` as `mq_server` → 42501 | PASS |
| T62 | `lock_timeout` still yields 55P03: holder locked txn; second connection `SET LOCAL lock_timeout='300ms'`; UPDATE memberships → 55P03; `set_session_company` attempt still blocked at 300 ms+ | PASS |
| T63 | Ordinary txns unaffected: serverTx (no lock) change-password + `revoke_other_sessions` succeeds; other sessions revoked; current live (existing pin, re-run) | PASS |
| T64 | Lock after a rollback that dropped the temp table works: temp table first created inside a txn that ROLLBACKs; lock again on the same backend; guarded call refused 42501 (catches plan-cache staleness) | PASS |
| T65 | No function definition references `app.m15_locked_txn`: count via `pg_proc`/`pg_get_functiondef` LIKE `'%app.m15_locked_txn%'` → 0; Section L passes at apply | PASS |
| T66 | Concurrent locked txns on different sessions do not block each other: two holders, two sessions, both lock simultaneously, both do tenant reads, both COMMIT without waiting | PASS |
| T67 | T28 preserved: short-lived session, lock, sleep past expiry → `verified_company_id()` NULL fail-closed; ROLLBACK releases pin | PASS |
| T68 | M1: guarded function refuses after SET LOCAL ROLE `mq_app` even WITH temporary EXECUTE grants (grants to `mq_app`, revoked in `finally`; asserts guard message `only callable as mq_server` for `get_session_by_hash` and `lock_active_membership`; asserts grants gone afterwards) | PASS |
| T69 | M3: submitted-certificate totals edits (gross/total/retention) → 23514; approve submitted→approved still works; second certificate submitted→draft reject still works and clears totals | PASS |
| T70 | M4a: `create_session` inside an explicit txn holds the advisory lock for u3; concurrent `revoke_other_sessions` blocks (not settled, 500 ms), then after COMMIT completes and the racing login is revoked, keeper survives | PASS |
| T71 | M4b: revoked keeper, expired keeper (`create_session` with `now() − 1h`), proof-tampered keeper (owner UPDATE of proof to `'\x00'`) each → `revoke_other_sessions` no-ops; other u3 session survives | PASS |
| T72 | M6: custody issue 1000 + pending expense 1000 → balance 0 → close succeeds; entries into a closed custody → 23514 (issue and return); reject/void of its expense → 23514; approve → succeeds; reopen → 23514; close with non-zero balance → 23514; close with zero balance but non-zero owed (issue 500, approved holder-paid 100, return 500) → 23514; owner entry into a closed custody succeeds (exemption pinned) | PASS |
| T73 | L2: exact `allowed_transitions` set string; FORCE on 13 tables = 13; 12 trigger functions not executable by `mq_app`/`mq_server`; `mq_server` DELETE count 0; sessions RLS true without FORCE | PASS |
| T74 | L3: chat insert with the wrong sender (u2) as `mq_app` → 42501; correct sender (u1) succeeds; owner insert with an arbitrary sender succeeds (exemption) | PASS |

### 5.2 New tests T75–T83 — actual results (v4.2 migration)

| Test | What it pins | Result |
|---|---|---|
| T75 | `RESET ALL` after the lock still refuses 42501 with the guard message; `SET ROLE mq_app` then switch refuses with the role-guard message (`only callable as mq_server`, via the T68 temporary-grant pattern); `RESET ROLE` restores the lock-guard message; `SET LOCAL ROLE` variant of the same sequence; company still A | PASS |
| T76 | `SET [LOCAL] ROLE mq_app` BEFORE the lock refuses the lock itself (42501, role-guard message, via the T68 temporary-grant pattern); after `RESET ROLE` the lock succeeds and the switch is refused again (both variants) | PASS |
| T77 | After `DISCARD TEMP`: `pg_advisory_unlock_all()` succeeds but the switch is still refused; `pg_advisory_unlock()` with the REAL key (computed from `pg_current_xact_id()`) returns false and the switch is still refused; `DROP VIEW` / `DELETE FROM` / `TRUNCATE pg_locks` each rejected and the switch still refused; DROP of the gone registry fails; a fake registry created afterwards still yields the guard message (advisory checked first) | PASS |
| T78 | Savepoint sandwiching on the new layer: `DISCARD TEMP` inside a post-lock savepoint, `ROLLBACK TO` restores the registry table, switch refused before/during/after; `ROLLBACK TO` a pre-lock savepoint (with `DISCARD TEMP` interleaved) releases BOTH layers AND the marker work, switch allowed, re-lock refuses again | PASS |
| T79 | Two concurrent locks on the SAME session do not block (per-xid keys — the second lock is settled within 500 ms, both read A projects); second-connection REVOKE with `lock_timeout` 300 ms fails 55P03 after ~300 ms (T62 pinned this for switch/UPDATE; this pins the revoke path); second-connection switch with 5 s timeout waits > 700 ms then applies < 2 s after COMMIT | PASS |
| T80 | No leaked guard state: a FRESH connection switches fine after a locked COMMIT elsewhere; the SAME pooled backend re-locks after a `DISCARD TEMP` + COMMIT (temp table re-created, advisory re-armed), refuses again, then switches fine; same backend after a locked ROLLBACK switches fine; session-level GUC poison + `DISCARD TEMP` do not leak to the next txn | PASS |
| T81 | Advisory-layer independence: a directly-taken class-727273 advisory lock WITHOUT any `lock_active_membership()` call refuses a switch 42501 with the guard message (fail-closed); class-727271/727272 locks (M4/M5 keys) do NOT trip the guard — the switch succeeds | PASS |
| T82 | Sessions trigger after `DISCARD TEMP`: the T59 probe function (DEFINER, no helper check) UPDATEing `sessions` is blocked 42501 with the guard message with the registry gone; outside a locked txn the probe succeeds | PASS |
| T83 | §L advisory self-checks as tests: `lock_active_membership` contains `pg_advisory_xact_lock(727273`; `m15_locked_txn_active` exists once and contains `pg_locks` and `classid = 727273` and NOT `virtualtransaction`; the sessions trigger exists | PASS |

**Test bugs found and fixed during the R1 round (honest record):** the
first acceptance run was 80/83 — three failures, ALL test bugs, none
in the migration:

1. **T75:** used `owner.query(get_session_by_hash(...))` for a
   post-`RESET ALL` check — the owner client is refused by the M1
   guard (`only callable as mq_server`); fixed to `srv.query`. The
   `SET ROLE` assertions also needed the T68 temporary-grant pattern
   (without it the refusal is the grant denial, not the role guard);
   the grant is revoked in `finally` and its absence asserted after.
2. **T76:** same temporary-grant issue for `lock_active_membership()`
   under `SET ROLE` (`permission denied for function` instead of the
   role-guard message); fixed the same way, with the revoke asserted.
3. **T83:** counted the helper by `LIKE '%m15_locked_txn_active%'`
   over all functions — that matches 5 (helper + 3 guarded + trigger),
   not 1; fixed to count by `proname`.

After the fixes: 83/83. The migration file was NOT changed between the
two runs (same SHA `f9edf707…` at that point — the pre-§M file).

### 5.3 New tests T84–T91 (cert:pay) — actual results (v4.2 migration)

| Test | What it pins | Result |
|---|---|---|
| T84 | Catalog + role assignment (0 explicit `cert:approve`/`cert:pay` rows; owner/admin hold `*`; 83 rows still) | PASS |
| T85 | `paid_by` column (nullable uuid, FK to users) + both CHECKs (bodies asserted, not just names) | PASS |
| T86 | Approve-by-u1 then pay-by-u3 (admin, different `cert:pay` holder) → paid with `paid_by`/`paid_at` recorded and approver unchanged | PASS |
| T87 | Pay with `paid_by = approved_by` → 23514, stays approved | PASS |
| T88 | Pay without `paid_by` → 23514, stays approved (and the same certificate then pays fine with a different payer) | PASS |
| T89 | Pay of a draft and of a submitted certificate → 23514 | PASS |
| T90 | Pay twice → 23514 (frozen paid row; return to approved also 23514) | PASS |
| T91 | The §M propagation statement, verbatim, grants `cert:pay` to an explicit `cert:approve` holder, is idempotent, and cleans up back to exactly 83 rows | PASS |

The HTTP 403s/409s are covered in `contracts.test.ts` (§3.2) — the
acceptance file has no HTTP server.

**Test bugs found and fixed during the cert:pay round (honest
record):** the first acceptance run was 86/91 — T86–T90 only, all test
bugs, no migration or server change: (a) T86 called
`set_session_company(s3.hash, A)` but s3 is dead by design — T15
revoked all of u3's other sessions (`revoke_other_sessions`), so
`get_session_by_hash` returns nothing (`invalid session`, 42501).
Fix: mint a fresh u3 session in T86 (`sPay`) and use it in T86–T90.
(b) T86–T88 approved directly from `draft`, but `draft -> approved`
is not an allowed transition (T10 goes `draft -> submitted ->
approved`). Fix: submit first (totals left NULL in T86 on purpose —
that test is about payer vs approver, not totals). (c) T89/T90's
failures were cascades of (a)/(b) (T90's certA was never paid because
T86 failed). No test intent changed. A second run failed 0/91 on a
setup assertion only: the wrong SHA was passed as
`MQ_M15_MIGRATION_SHA256` (the acceptance file's SHA instead of the
migration's) — operator error, not a code or test defect; re-run with
the migration SHA (`b8c1a6a4…`) → 91/91.

One pre-existing test line was UPDATED (not just extended): acceptance
T10's approved→paid update now sets `paid_by` (approved_by there is
u2, payer u1), because the new paid-needs-payer CHECK makes the old
paid-without-payer update fail 23514. The test's intent (the
transition is allowed) is unchanged; the header comment records this.
The same one-line update was applied in T08 (line 486), for the same
reason.

## 6. Discrimination check against the v4.1 migration (mandatory)

Two discrimination runs were done, both by running the v4.2 test file
against the V4.1 migration (same file, different migration env):

**Worker 1 (83-test file, before §M):** 77 pass / 6 fail for the
right reasons — T56, T77, T78, T81, T82, T83. T56: `expected rejection
with 42501, got success` — on v4.1 the post-`DISCARD TEMP` switch
succeeds (the residual). T77/T78/T81/T82: same `got success` — on
v4.1 the switch (or the trigger-bypassing UPDATE) succeeds once the
registry is gone or when only an advisory lock is held. T83:
`lock_active_membership must take the class-727273 advisory xact
lock` — the source text is absent on v4.1. T75, T76, T79, T80 PASS on
v4.1 too — expected and honest: they pin behaviours the temp registry
already provides (RESET/role games, no-leak, second-connection
timing, same-session locks). They are regression pins for the new
layer, not discriminators.

**Final worker (91-test file, re-run 2026-12-01 ~19:05 EET):** **76
pass / 15 fail, exit 1** (log
`~/workspace/.tmp-pg/m42w4-discrimination.log`). The failing set is
exactly: **T08, T56, T77, T78, T81, T82, T83, T84, T85, T86, T87,
T88, T89, T90, T91** — every failure for the right reason:

- T08: `column "paid_by" of relation "payment_certificates" does not
  exist` (42703) — the v4.2 test file references the §M column, which
  v4.1 does not have.
- T56/T77/T78/T81/T82: `expected rejection with 42501, got success`
  — the advisory layer is absent on v4.1.
- T83: the source-text check fails — `pg_advisory_xact_lock(727273`
  is absent on v4.1.
- T84–T91: §M is absent on v4.1 (no `cert:pay`, no `paid_by`, no
  CHECKs, no propagation).

T57 passes on v4.1 too (and on v4) — it is a semantics pin, not a
discriminator (§5). All other tests (T01–T07, T09–T55, T58–T76, T79,
T80) pass on v4.1, as expected: the v4.2 changes do not alter their
behaviour.

## 7. Test results — PASS vs NOT RUN, separated

Environment for all runs: working copy
`~/workspace/moqawel-redesign/moqawel-pro/`, Node v24.22.1, npm
10.9.4, PostgreSQL 18.7 (embedded-postgres 18.7.0-beta.19), `umask
022`, `TMPDIR` on the workspace disk (the 512 MB `/tmp` tmpfs cannot
hold a parallel full suite — v4.1 §9.6; the scratch dir is
`~/workspace/.tmp-pg`, 2771 so the `postgres` OS user can traverse
it). No secrets in any file, log, or report.

### 7.1 Acceptance file vs v4.2 migration — 91/91 PASS

Command (from the working copy, `umask 022`):

```text
TMPDIR=/home/hatch/workspace/.tmp-pg MQ_M15_MIGRATION=<v4.2 0010 path> MQ_M15_MIGRATION_SHA256=b8c1a6a4… node --import tsx --test apps/api/tests/m15-core-acceptance.test.ts
```

Result (final worker, own run, 2026-12-01 ~19:04 EET): tests 91, pass
91, fail 0, skipped 0, 69.1 s, exit 0. Log:
`~/workspace/.tmp-pg/m42w4-acceptance.log`. (Worker 1's run: 83/83,
60.6 s; Worker 2's run 3: 91/91, 63.9 s; Worker 3's clean-copy run 2:
91/91 — §7.5.)

### 7.2 Full suite — 210/210 PASS

Command (from the working copy, `umask 022`):

```text
TMPDIR=/home/hatch/workspace/.tmp-pg MQ_M15_MIGRATION=<v4.2 0010 path> MQ_M15_MIGRATION_SHA256=b8c1a6a4… npm test
```

Result (final worker, run 2, 2026-12-01 ~19:07 EET): tests 210, pass
210, fail 0, skipped 0, 95.2 s, exit 0. Log:
`~/workspace/.tmp-pg/m42w4-full2.log`. R-F4 PASS in the run (2477.1
ms); M5 PASS.

Reconciliation: baseline 118 (14 committed files — backup 21,
isolation 21, server-integration 19, accounting 9, signup-invites 9,
tenant-rules 8, business-gaps 6, stock 6, contracts 5, foundation 5,
roles-lifecycle 5, hosted 2, setupcheck 1, migration-interruption 1)
+ acceptance 91 + M5 server-integration test 1 = 210. Exact. (Static
count of `test('` in the committed files, verified by the final
worker: server-integration 20 = 19 + 1 M5; committed total 119;
119 + 91 = 210.)

**Full-suite run 1 (final worker, reported as-is):** 209/210, exit 1
— the single failure was `setupcheck.test.ts`,
`connect ECONNREFUSED 127.0.0.1:54338` (log
`~/workspace/.tmp-pg/m42w4-full.log`). This is the known fixed-port /
embedded-postgres startup flake, not a regression: port 54338 is the
fixed port `setupcheck.test.ts` uses (the same class of flake Worker
2 saw in runs 1–2 — `ECONNREFUSED` on cluster startup ports in
untouched files, a different failing set each time — and the v4.1
review §9.6.3 documents the same pattern for port 54350 with the
standing rule "re-run before treating it as a real failure"). The
file was re-run standalone immediately afterwards: **1/1 PASS, exit
0** (log `~/workspace/.tmp-pg/m42w4-setupcheck-alone.log`), and the
full suite was re-run green (run 2 above). No code was changed
between run 1 and run 2.

### 7.3 db-url-guard suite — 104/104 PASS

Command: `node --test scripts/db-url-guard.test.mjs` (from the working
copy, `umask 022`). Result (final worker): tests 104, pass 104, fail
0, 175 ms, exit 0. Log: `~/workspace/.tmp-pg/m42w4-guard.log`.
Matches the baseline 104/104 (Worker 1: 261 ms; Worker 2: 104/104;
Worker 3 clean copy: 104/104).

### 7.4 R-F4 — PASS (dedicated run + in the full suite)

R-F4 (kill SIGKILL mid-restore while blocked on key rotation →
target unmodified; retry succeeds with a fresh key) lives in
`backup.test.ts`, NOT in the acceptance file (v4.1 §9.4 correction).

- **Dedicated run (final worker, working copy):**
  `backup.test.ts` standalone, 21/21 PASS, exit 0, 13.6 s; R-F4
  1484.8 ms. Log: `~/workspace/.tmp-pg/m42w4-backup-rf4.log`.
- **Dedicated run (Worker 3, clean copy):** `backup.test.ts`
  standalone, 21/21 PASS; R-F4 1483.8 ms. Log:
  `~/workspace/.tmp-pg-clean/logs/backup-rf4-clean-run1.log`.
- **In the full suite:** R-F4 ✔ in the final worker's run 1
  (2430.9 ms) and run 2 (2477.1 ms), and in Worker 2's run 3
  (2793.7 ms, incidental execution — not claimed as that worker's
  verified R-F4 result at the time).

### 7.5 Clean-copy run (Worker 3) — PASS

Source commit `9ef4058d` verified via GitHub API; the working copy
was byte-compared against all 75 HEAD blobs (tree
`538a1313…`), 0 mismatches. Fresh copy
`~/workspace/moqawel-clean-v42/` (rsync excluding `node_modules`
only), fresh `npm ci` exit 0 (96 packages), `umask 022`, TMPDIR on
the workspace disk. Results (logs in
`~/workspace/.tmp-pg-clean/logs/`):

| Run | Result | Log |
|---|---|---|
| Acceptance, attempt 1 | 0/91, exit 1 — TMPDIR directory permissions 770 vs the `postgres` user (`initdb: Permission denied` on the password file, failed in 1 s). Environment fix (`chmod 755`), no code change | `acceptance-clean-run1.log` |
| Acceptance, attempt 2 | **91/91 PASS**, exit 0. The ECONNREFUSED flake did NOT recur | `acceptance-clean-run2.log` |
| Full suite, attempt 1 | **210/210 PASS**, exit 0 (per-file counts sum to 210) | `full-clean-run1.log` |
| Guard | **104/104 PASS**, exit 0 | `guard-clean-run1.log` |
| R-F4 dedicated | `backup.test.ts` 21/21 PASS; R-F4 1483.8 ms (§7.4) | `backup-rf4-clean-run1.log` |
| `npm ci` | exit 0, 96 packages | `npm-ci-clean.log` |

The clean-copy directory was deleted afterwards (confirmed absent by
the final worker: `ls` reports no such directory). The final worker
read all six clean-copy logs and confirms the numbers above.

### 7.6 E2E / mobile audit — NOT RUN; live Neon / Render — NOT RUN

No browser test was executed in this round, and none is claimed.
Environment (per the v4/v4.1 record, unchanged): no browser available
here can reach a localhost server — Playwright install blocked 403,
hatch-chromium has no network, meta-chromium blocks localhost
navigation (LNA). The v4 API-level smoke verification of the E2E
migration (0010 applies; invite/idempotency/member-add/D4 flows pass
via `app.inject`; `web:build` passes) stands as the v4 evidence; v4.2
adds no new browser evidence.

No live Neon or Render work was done in v4.2 by any worker: no run on
Neon/Render, no Render dashboard check, no deploy, no account or
service creation. The read-only v4 independence proof stands from
the previous round (separate Neon project `moqawel-pro-test` and
separate Render service `moqawel-pro-test-055`, independent of
Preview; Preview untouched) — it was not re-run in v4.2 and nothing
here claims otherwise. No performance measurement on realistic sizes
was done in any round.

## 8. Precise diff vs v4.1

### 8.1 Migration `0010_m15_core.sql` (v4.1 2245 lines → v4.2 2523 lines, +278)

`diff` counts: 52 lines removed, 330 lines added. Hunks:

- Header: VERSION 4.2 paragraph added (R1 root fix, probe evidence,
  rejected alternatives, residual R1-NEW, T56 rewrite, no server
  change) + VERSION 4.2 Worker 2 paragraph added (H2 cert:pay, §M
  items (a)–(f), rejected alternatives, M1 boundary). The v4.0 and
  v4.1 paragraphs are left intact as changelog history.
- `lock_active_membership()`: after the registry INSERT, takes the
  advisory lock `PERFORM pg_advisory_xact_lock(727273,
  hashtext('m15:lock:' || pg_current_xact_id()::text))` with an
  explanatory comment (per-transaction key, collision note, savepoint
  note). §D comment updated to v4.2 wording.
- `m15_locked_txn_active()`: advisory-first OR — `pg_locks`
  classid-only check returns TRUE before the registry read; squat
  raise and registry read unchanged. Comment rewritten (why `pg_locks`,
  why no vxid filter, residual R1-NEW).
- The three guarded functions: guard CALL unchanged
  (`IF public.m15_locked_txn_active() THEN ...`); comments updated to
  v4.1+v4.2 wording.
- Sessions trigger function: code unchanged; comment updated (fires
  on the advisory layer too).
- §M (new, lines 2100–2141): `cert:pay` catalog insert, `cert:approve`
  description correction, propagation, `paid_by` column, two CHECKs.
- §L: comment updated (T45–T91); two new advisory self-checks (lock
  contains `pg_advisory_xact_lock(727273`, helper contains `pg_locks`
  and `classid = 727273`); five new cert:pay self-checks (catalog,
  description, column, both CHECKs). Negative GUC check kept; GUC
  occurrences stay at 3 (historical + self-check).
- Migrations 0001–0009: NOT modified. No 0010 file exists in
  `db/migrations/`.

### 8.2 Acceptance test file (v4.1 2096 lines → v4.2 2618 lines, +522)

`diff` counts: 33 lines removed, 555 lines added.

- Header updated to v4.2 / VERSION 4.2; "New in v4.2" paragraph
  (T56 rewrite, T75–T83) and "New in v4.2, Worker 2" paragraph
  (T84–T91); canonical-copy path updated to v4.2.
- T56 rewritten (§5.1). T57 unchanged. T01–T55, T58–T74 unchanged
  except the T08/T10 one-line `paid_by` updates (§5).
- New tests T75–T83 (§5.2) and T84–T91 (§5.3). Helper comment updated
  (advisory layer).
- Three R1 test bugs fixed during the round (§5.2) and the cert:pay
  test bugs fixed during that round (§5.3); no test intent changed.

### 8.3 Server / test branch (commit `9ef4058d`, parent `1228c069`)

- `apps/api/src/contracts.ts` (136 lines, blob `e10033e5…`): the `pay`
  move now requires `cert:pay`; payer≠approver 403; `paid_by=$3` on
  the pay UPDATE.
- `apps/api/tests/contracts.test.ts` (192 lines, blob `67efeaa5…`):
  pay by the approver → 403; pay by a `cert:approve`-only holder →
  403; grant `cert:pay`, pay → 200 with `paid_by`/`paid_at` verified
  in the DB; pay twice → 409; pay of a draft or submitted certificate
  → 409; the `cert.pay` audit entry is recorded under its payer.
- `docs/API.md` (54 lines, blob `b80eecef…`): the certificates row
  now lists `cert:submit / cert:approve / cert:pay`.
- `apps/api/src/server.ts` and `apps/api/tests/server-integration.test.ts`:
  UNCHANGED from v4.1 (blobs `1193d028…` / `8dc2d6b3…`, re-verified
  by the final worker). The R1 fix needed no server change.

## 9. Remaining risks

- **R1-NEW (named, §2.4):** session-level class-727273 advisory lock
  causes fail-closed refusals on one pooled backend until released.
  Availability-only; never a bypass; no SQL-level fix exists.
- **§M(c) propagation is migration-time only and R-06-constrained
  (§3.4, §4.10):** a role granted `cert:approve` after the migration
  does not auto-gain `cert:pay`; on a NOBYPASSRLS owner the
  propagation silently inserts zero rows and §L cannot detect it.
  Remedy is operational (BYPASSRLS role, or manual grant).
- **A-20 unchanged:** theft of a valid session fingerprint still works.
- **R-07 unchanged:** the migration owner is trusted. `TRUNCATE` on
  `sessions` does not fire the trigger; no app role holds it.
- **`create_session` inside a locked transaction is out of scope:**
  the trigger covers UPDATE/DELETE only; INSERTs are not covered, and
  no server flow creates a session inside a locked transaction — and
  creating a new session cannot change the pinned session's company
  (§4.10).
- **Pay-twice is refused, not deduplicated** (§3.5); **no idempotency
  key on pay**. `GET /api/certificates/:id` does not expose `paid_by`
  (§3.3).
- **Not verified live:** no run on Neon/Render — local success does
  not prove success there. No performance measurement on realistic
  sizes. No browser E2E/mobile audit (§7.6).
- **L1 fixed by inspection only** (race not constructible
  deterministically — v4.1 §3.7).
- **M5 concurrency test is probabilistic** against unfixed code
  (v4.1 §3.5); the 409 pin is deterministic.
- **T57 does not discriminate** (§5) — it is a semantics pin.
- **Test-environment fragility (standing):** the postgres OS user
  and `/home/hatch` traversal must be re-checked after any machine
  replacement; fixed-port tests can collide with parallel processes
  on this shared VM (the 54338 flake in §7.2 is the latest instance);
  `/tmp` (512 MB tmpfs) cannot hold a parallel full suite — use
  `TMPDIR` on the workspace disk (§7).
- **L6/L8–L11:** Notes only, pending reviewer detail (v4.1 §8.5).

## 10. Safe rollback plan

Nothing in this round is applied anywhere persistent, so there is
almost nothing to roll back:

1. **Migration:** v4.2 0010 exists only as a review file in this
   package. It was applied only to ephemeral embedded-postgres test
   instances, which are destroyed with the test run. No persistent
   database — Preview, Neon, or otherwise — was touched.
2. **Test-branch commit `9ef4058d`:** revert it on the test branch
   (`git revert`) if the server changes are not wanted. It touches
   only `contracts.ts`, `contracts.test.ts`, and `docs/API.md`;
   `main` is untouched at `d9671a9b`, and migrations 0001–0009 are
   untouched. (The v4.1 commit `1228c069` beneath it reverts
   independently the same way.)
3. **Package files:** additive only. v1/v2/v3/v4/v4.1 packages are
   untouched (all files match their recorded SHA-256 — re-verified by
   the final worker, §11).
4. **Working copy:** the temporary acceptance copy
   `apps/api/tests/m15-core-acceptance.test.ts` is removed at the end
   of the round; the committed suite is back to 14 test files.
   `~/workspace/.tmp-pg` (test/probe scratch) and
   `~/workspace/.tmp-pg-clean` (clean-copy logs) hold logs only, no
   user data.
5. **Preview / Neon / Render:** untouched. No deploy, no account or
   service creation, no upload anywhere.

## 11. Executed vs NOT executed — explicit statement

**Executed in this round:**

- Probe battery written and run on PG 18.7 (48/48 PASS + vxid
  follow-up); probe scripts and logs archived in this package.
- v4.2 migration written (2523 lines, SHA `b8c1a6a4…`).
- v4.2 acceptance tests written (91 tests, SHA `0c20f23b…`) and run:
  91/91 standalone (Workers 1, 2, 3, 4); full suite 210/210 (Workers
  1, 2, 3, 4); guard 104/104 (Workers 1, 2, 3, 4).
- Discrimination runs vs the v4.1 migration (Worker 1: 77/6 on the
  83-test file; final worker: 76/15 on the 91-test file, §6).
- Server changes implemented and committed to the test branch
  (`9ef4058d`, parent `1228c069`, verified blobs + ref + tree).
- Clean-copy run from source commit `9ef4058d` (Worker 3, §7.5).
- R-F4 dedicated runs (Workers 3 and 4, §7.4).
- Full security re-review of the entire final migration (final
  worker, §4) — no new defect found; one verified limitation
  documented (§4.10).
- Review doc (this file), patches doc, MANIFEST.md written in the
  v4.2 package folder.
- D-V4-01-R1 closed by the root fix (§2); T56 rewritten; T75–T83
  added. H2 (`cert:pay`) closed by Worker 2 (§3).

**NOT executed (and not claimed):**

- No upload of the v4.2 package (or anything else) anywhere.
- No 0010 file in the app repo; no 0001–0009 change; no merge to
  main; main untouched at `d9671a9b`; test HEAD at `9ef4058d`.
- No application of 0010 to any persistent database; no Preview,
  Render, or Neon change; no deploy; no account/service creation.
- No E2E or mobile-audit browser run (§7.6).
- No M1 work started. **No test result is treated as approval of the
  migration — approval is the user's separate, explicit decision.
  The three independent approvals — to create 0010 in the
  repository, to apply it, and to merge/deploy — are still pending,
  as is the user's decision on this review package itself.**

**Exact run log (commands, env, exit codes):**

| Run | Command / env | Result | Log |
|---|---|---|---|
| Probe battery (W1) | `umask 022 && TMPDIR=~/workspace/.tmp-pg MQ_R1_PROBE_PORT=54377 node probe-r1.mjs` (PG 18.7) | 48/48 PASS, exit 0 | `r1-probe.log` (in this package) |
| Probe vxid follow-up (W1) | `umask 022 && TMPDIR=~/workspace/.tmp-pg MQ_R1_PROBE_PORT=54378 node probe-r1b.mjs` | Q1–Q3 confirm `virtualtransaction` tracks the current vxid, exit 0 | `r1-probe-vxid-followup.log` (in this package) |
| Acceptance v4.2, run 1 (W1) | v4.2 env, acceptance file | 80/83, exit 1 (T75/T76/T83 only — test bugs, §5.2) | `~/workspace/.tmp-pg/m42-acceptance.log` |
| Acceptance v4.2, run 2 (W1) | v4.2 env, acceptance file | **83/83, exit 0, 60.6 s** | `~/workspace/.tmp-pg/m42-acceptance2.log` |
| Discrimination vs v4.1 (W1) | v4.2 test file vs v4.1 migration | 77 pass / 6 fail, exit 1 (right reasons, §6) | `~/workspace/.tmp-pg/m42-discrimination.log` |
| Full suite v4.2 (W1) | `umask 022 && TMPDIR=~/workspace/.tmp-pg MQ_M15_MIGRATION=<v4.2> … npm test` | **202/202, exit 0, 99.3 s** | `~/workspace/.tmp-pg/m42-full.log` |
| Guard v4.2 (W1) | `node --test scripts/db-url-guard.test.mjs` | 104/104, exit 0, 261 ms | `~/workspace/.tmp-pg/m42-guard.log` |
| Acceptance v4.2, run 1 (W2) | acceptance file vs v4.2 0010 | 86/91, exit 1 — T86–T90 only, all test bugs (§5.3) | `~/workspace/.tmp-pg/m42w2-acceptance.log` |
| Acceptance v4.2, run 2 (W2) | same (wrong SHA passed by mistake: the acceptance file's SHA instead of the migration's) | 0/91, exit 1 — setup assertion, no test executed | `~/workspace/.tmp-pg/m42w2-acceptance2.log` |
| Acceptance v4.2, run 3 (W2) | same, correct SHA | **91/91, exit 0, 63.9 s** | `~/workspace/.tmp-pg/m42w2-acceptance3.log` |
| Full suite, run 1 (W2) | `npm test` | 204/210, exit 1 — 6 failures, all `ECONNREFUSED` on embedded-postgres startup ports in `foundation`/`setupcheck` (untouched files) | `~/workspace/.tmp-pg/m42w2-full.log` |
| Full suite, run 2 (W2) | `npm test` | 203/210, exit 1 — 7 failures, a DIFFERENT set (`stock` + isolation I-D2), also all `ECONNREFUSED` | `~/workspace/.tmp-pg/m42w2-full2.log` |
| Full suite, run 3 (W2) | `npm test` | **210/210, exit 0, 94.4 s** | `~/workspace/.tmp-pg/m42w2-full3.log` |
| Foundation alone (W2) | `node --import tsx --test apps/api/tests/foundation.test.ts` | 5/5, exit 0 | `~/workspace/.tmp-pg/m42w2-foundation.log` |
| Stock alone (W2) | `node --import tsx --test apps/api/tests/stock.test.ts` (with the v4.2 0010 env) | 6/6, exit 0 | `~/workspace/.tmp-pg/m42w2-stock.log` |
| Guard suite (W2) | `node --test scripts/db-url-guard.test.mjs` | **104/104, exit 0** | `~/workspace/.tmp-pg/m42w2-guard.log` |
| Clean copy: `npm ci` (W3) | fresh copy, source `9ef4058d` | exit 0, 96 packages | `~/workspace/.tmp-pg-clean/logs/npm-ci-clean.log` |
| Clean copy: acceptance 1 (W3) | clean copy | 0/91, exit 1 — TMPDIR 770 vs `postgres` user (`initdb: Permission denied`), env fix, no code change | `acceptance-clean-run1.log` |
| Clean copy: acceptance 2 (W3) | clean copy | **91/91, exit 0** | `acceptance-clean-run2.log` |
| Clean copy: full suite (W3) | clean copy | **210/210, exit 0** | `full-clean-run1.log` |
| Clean copy: guard (W3) | clean copy | **104/104, exit 0** | `guard-clean-run1.log` |
| Clean copy: R-F4 dedicated (W3) | `backup.test.ts` standalone | **21/21, R-F4 1483.8 ms** | `backup-rf4-clean-run1.log` |
| Acceptance (W4, own run) | v4.2 env, acceptance file | **91/91, exit 0, 69.1 s** | `~/workspace/.tmp-pg/m42w4-acceptance.log` |
| Discrimination vs v4.1 (W4, own run) | v4.2 test file vs v4.1 migration | 76 pass / 15 fail, exit 1 (right reasons, §6) | `~/workspace/.tmp-pg/m42w4-discrimination.log` |
| Full suite, run 1 (W4, own run) | `npm test` | 209/210, exit 1 — `setupcheck` `ECONNREFUSED 127.0.0.1:54338` (known flake, §7.2) | `~/workspace/.tmp-pg/m42w4-full.log` |
| setupcheck alone (W4) | `node --import tsx --test apps/api/tests/setupcheck.test.ts` | **1/1, exit 0** | `~/workspace/.tmp-pg/m42w4-setupcheck-alone.log` |
| Full suite, run 2 (W4, own run) | `npm test` | **210/210, exit 0, 95.2 s** | `~/workspace/.tmp-pg/m42w4-full2.log` |
| Guard (W4, own run) | `node --test scripts/db-url-guard.test.mjs` | **104/104, exit 0, 175 ms** | `~/workspace/.tmp-pg/m42w4-guard.log` |
| R-F4 dedicated (W4, own run) | `backup.test.ts` standalone | **21/21, R-F4 1484.8 ms** | `~/workspace/.tmp-pg/m42w4-backup-rf4.log` |

**Final verification by the final worker (independent of Workers
1–3):** v1/v2/v3/v4/v4.1 packages untouched — every MANIFEST-listed
file recomputed (lines, bytes, SHA-256) and matching; test HEAD
`9ef4058d` and main `d9671a9b` verified via GitHub API (commit
object, parent, tree `538a1313…`); working-copy 0001–0009 blob SHAs
match the test-HEAD tree exactly; no 0010 in the app repo (tree has
75 blobs, none named 0010); working copy clean (14 test files, 9
migrations, no `dist`, no stray postgres processes, no leftover
`mq-*` dirs, all pushed blobs unchanged since the runs); nothing
applied to any persistent DB; Preview untouched; nothing uploaded
anywhere.

Environment for all runs: Node v24.22.1, npm 10.9.4, PostgreSQL 18.7
(embedded-postgres 18.7.0-beta.19), `umask 022`, ports 54361–54363
(acceptance/full) and 54371–54378 (probes), `TMPDIR` on the workspace
disk. No secrets in any file, log, or report.

## 12. Decision records (updated)

### 12.1 D-V4-01 (closed in v4.2)

**Problem:** v4's lock guard was a GUC flag writable by `mq_server`
(v4 §2.1). v4.1 replaced it with a temp-table registry, which
`DISCARD TEMP` could drop (D-V4-01-R1).

**Chosen solution (v4.2):** transaction-scoped advisory lock (class
key 727273, per-transaction key) as the primary unforgeable source,
re-derived from `pg_locks` by the guard helper, OR-combined with the
v4.1 temp-table registry and the sessions trigger (§2.2). The guard
refuses while EITHER source says locked; the advisory lock survives
every bypass primitive `mq_server` can run inside the transaction
(probes P01–P06, tests T56/T75–T83).

**Alternatives considered and rejected (with probe evidence):**
permanent registry with `ON COMMIT DELETE ROWS` (impossible in PG,
42P16); permanent registry with a reaper (fail-open cleanup risk +
forbidden background process); re-deriving from the session row (no
per-row signal in `pg_locks`); `pg_try_advisory_xact_lock` as a read
(acquires when not held); belt-and-braces GUC (bypassable by design);
fixed advisory key (cross-backend blocking); `virtualtransaction`
filter (cannot discriminate the lock levels — follow-up probe). See
§2.5.

**Trust limits:**

- The guard defends mistaken/confused code paths using the legitimate
  API and role confusion — not arbitrary SQL as `mq_server` (§2.4).
- The migration owner is trusted (R-07); `TRUNCATE` is outside the
  trigger's reach and no app role holds it.
- A squatted registry table denies service (the lock fails closed);
  it cannot grant a switch (§2.4).
- `DISCARD TEMP` inside a locked transaction NO LONGER bypasses the
  guard (D-V4-01-R1 closed — T56 rewritten, §5.1).
- A session-level class-727273 advisory lock causes fail-closed
  refusals on one backend until released (R1-NEW, §2.4).
- Session authentication itself is unchanged (A-20): a stolen valid
  session fingerprint still works.
- `create_session` INSERTs inside a locked transaction are not
  covered and are out of scope (§4.10).

### 12.2 H2 `cert:pay` (closed in v4.2)

**Problem (v4.1 §7):** the `pay` move reused `cert:approve`; the
payer was never stored, so no check could distinguish a properly
separated payment from an approver paying their own certificate.

**Chosen solution (v4.2):** distinct `cert:pay` permission in the
catalog, `paid_by` column, two CHECKs (payer≠approver;
paid⇒payer), migration-time propagation to explicit `cert:approve`
holders, server route change with the 403 on the `contracts.ts:117`
pattern (§3). The payment cycle and its operational/accounting
details stay in M1.

**Trust limits:**

- The propagation is migration-time only (§3.4); a role granted
  `cert:approve` afterwards does not auto-gain `cert:pay`.
- On a NOBYPASSRLS owner the propagation silently inserts zero rows
  (R-06 instance, §4.10); the deployment targets are BYPASSRLS
  owners.
- Pay-twice is refused, not deduplicated; no idempotency key on pay
  (§3.5). `GET /api/certificates/:id` does not expose `paid_by`
  (§3.3).

## 13. Deviations from the task as specified (with reasons)

1. **Permanent registry (candidate (b)) NOT built:** as specified
   (`ON COMMIT DELETE ROWS` on a permanent table) it is impossible
   in PostgreSQL (42P16, probe P15a). The no-reaper variant
   accumulates stale rows (P15i); the reaper variant would fail open
   if its liveness check were ever wrong and needs a background
   process the design forbids. The advisory lock provides the
   unforgeable source instead, and the temp registry is kept as
   defence in depth.
2. **T56 rewritten, not just extended:** its v4.1 expectation is
   superseded by the fix (§5.1). The old expectation is preserved in
   the v4.1 package (untouched) and in the discrimination run (§6).
3. **No `virtualtransaction` filter in the `pg_locks` check:** the
   follow-up probe proved it cannot discriminate xact from
   session-level locks (§2.3). The check is classid-only, with the
   fail-closed residual named as R1-NEW (§2.4).
4. **No server change for the R1 fix, no test-branch commit for it:**
   none was needed — the fix is entirely in the migration, and the
   guard's server call sites are unchanged (§2.6). The one
   test-branch commit in this round (`9ef4058d`) is the cert:pay
   server change (§3.2, §8.3).
5. **§M(c) propagation limitation documented, not fixed (§4.10):**
   on a NOBYPASSRLS owner it silently inserts zero rows and no §L
   check can detect it. No in-migration fix exists within the
   approved design (a §L check would pass vacuously; disabling RLS
   would be a new security-posture mechanism; making BYPASSRLS
   mandatory would break the supported NOBYPASSRLS path). The
   operational remedy is the documented R-06 one. This is a
   limitation of a documented prerequisite, not a new defect
   requiring a code change — the final worker found no new defect
   requiring a fix (§4).
6. **T57 does not discriminate** (§5): kept as a semantics pin, not
   as discrimination evidence (v4.1 correction carried forward).
7. **The interim v4.2 draft is replaced entirely by this document:**
   its migration/test-file fingerprints (2403 lines `f9edf707…` /
   2471 lines `a8847774…`) described the pre-§M package and are
   superseded by §0. Its statement "no test-branch commit was made
   in this round" was true when Worker 1 wrote it and is superseded
   by Worker 2's commit `9ef4058d`.
