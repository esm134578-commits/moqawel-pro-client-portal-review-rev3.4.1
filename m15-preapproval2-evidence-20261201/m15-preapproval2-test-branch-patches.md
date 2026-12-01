# Test-branch patches — pre-approval-#2 evidence round (2026-12-01)

## Commit

- Repo: `esm134578-commits/moqawel-pro-preview`, branch `test`.
- Base verified before pushing: `2a92f6d35521479df404146515354116f8ccb261`
  (parent `9ef4058d…`); dry-run first, abort-on-mismatch at every step.
- New commit: **`f231e1cd6d2e7e4d62598d7b05b995fdc16cc331`**
  (tree `5882746c7c90a394b6d3d890f14439128e0cf4f1`), message:
  «M1.5: R1-NEW pool cleanup — discard backends holding a session-level
  advisory lock 727273 (test branch only)».
- Verified after the update via GitHub API: ref `refs/heads/test` =
  `f231e1cd6…`, parent `2a92f6d3`, tree `5882746c…`; `main` still
  `d9671a9b8371a7e9c022564b5e33331545a0eac9`.

## Files (2, no deletions)

| File | Lines (split) | Bytes | SHA-256 | Git blob |
|---|---|---|---|---|
| `apps/api/src/server.ts` | 794 | 58,295 | `ffc1ee564e3f260b6682e5864054ea26d2b1914554bb84454f49d1e9569ecab1` | `874bb2b8b80890246d6ab67ecc116eaba9480432` |
| `apps/api/tests/r1new-pool-cleanup.test.ts` | 250 | 16,450 | `29cbe0547a31375bb94da7b769629de25c8b0b8e886740f203029b2b58149bf4` | `6797ed709b0b18b7f85d58566a70bc1db763882d` |

Blob SHAs verified against local `git hash-object` (by the worker and
re-verified by the coordinator). Tree diff vs base: exactly those two
files (plus mechanical parent directory tree SHAs). 0001–0009 blobs
identical, 0010 blob (`8b1db754…`, 148,717 bytes) identical.

## What changed

- `server.ts`: new `acquireCleanClient()` (probes `pg_locks` for a
  session-level advisory lock classid 727273 on the backend before
  BEGIN; discards the backend with `release(err)` and retries on a
  fresh one, bounded at pool-max + 2) and new `guardedQuery()` (same
  guarantee for the two bare-pool guarded calls: switch and logout).
  See §2 of the evidence report for the mechanism, rejected
  alternatives, and the proof test.
- `r1new-pool-cleanup.test.ts`: new test R1N-1…R1N-5 (copy included in
  this package as `r1new-pool-cleanup.test.ts`).

## What did NOT change

- No migration file in the commit; 0001–0010 untouched; no other repo
  touched; nothing deployed; Preview untouched.
