# MANIFEST — MOQAWEL PRO M1.5 Core Review v4.2 (FINAL)

Package folder:
`moqawel-pro-continuation/files/moqawel-pro-M15-core-review-20261201-v4.2/`

Line counts are Python `split('\n')`. SHA-256 via `sha256sum`.
This file lists every file in the package. MANIFEST.md carries no
self-hash. The review doc's own SHA-256 is recorded in the final
worker's report-back to the parent agent, not here.

| File | Lines | Bytes | SHA-256 |
|---|---|---|---|
| `0010_m15_core.sql` | 2523 | 148717 | `b8c1a6a45a1e5376baaa0dc2cc7f320959e3119ca8cf9860011b9da59a6ea7c8` |
| `m15-core-acceptance.test.ts` | 2618 | 204066 | `0c20f23ba974f151983b420f675ddf7991d86e253a3ad6f4c21b9a7ee133e4a2` |
| `moqawel-pro-M15-core-review-20261201-v4.2.md` | 1571 | 101994 | (see worker report-back) |
| `m15-v4.2-test-branch-patches.md` | 89 | 4705 | `7429486f667beaf22080e276196e22edd269bb9be7fddc123185ac1b59b85fc3` |
| `m15-v4.2-certpay-test-branch-patch.md` | 70 | 3349 | `7c30438a72a7b02ccca09aa4a47181586e1961c633978c96aa1277fde2b5cf50` |
| `r1-probe.mjs` | 337 | 21188 | `8f8b26f76eebb7e560140b7277c2941ccc901627c0205bdc72cb5da88cac723a` |
| `r1-probe.log` | 143 | 8818 | `2be52362a72a7c93dc30ed48f1b9e8c09f7ce8b44fb9501034390f488a3c58b9` |
| `r1-probe-vxid-followup.mjs` | 38 | 2435 | `0243eaddedb4cbd35bd4ac737d56aaed19e409b91f401f6a3aa93940d0286453` |
| `r1-probe-vxid-followup.log` | 65 | 3016 | `b7e0489f935b799151f1700c0c8d8d096bbbf1e9ea67f0f79414d810a5a89f91` |
| `MANIFEST.md` | — | — | (no self-hash) |

Reference — v4.1 (unchanged, DO NOT MODIFY):

| File | Lines | Bytes | SHA-256 |
|---|---|---|---|
| v4.1 `0010_m15_core.sql` | 2245 | 129920 | `723dd342ff61eea6397fdd39a5d516db026212101e6af5b82f293076358301a1` |
| v4.1 `m15-core-acceptance.test.ts` | 2096 | 163590 | `aed7d56c70c605ecba4405172b2aa80a8f08468c35b6171d2b6f7dbc7e7a1182` |

Test results for this package: acceptance file 91/91 PASS; full
suite 210/210 PASS (incl. acceptance copy); db-url-guard 104/104
PASS; probe battery 48/48 PASS; R-F4 PASS (in `backup.test.ts`);
discrimination vs v4.1: 76 pass / 15 fail, all for the right reasons;
clean-copy run PASS from source commit `9ef4058d`; E2E / mobile audit
NOT RUN; no live Neon/Render run in v4.2.
Test-branch commit: `9ef4058d52334cc3b0f86478e6c46e945cda9fc3`
(parent `1228c069`). Test success is NOT approval of the migration.
