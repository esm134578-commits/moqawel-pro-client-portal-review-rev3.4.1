// guard-explicit-check.mjs — Proof 3 (independence) explicit guard check.
// REGENERATED 2026-12-01 ~21:47 EET (regen run; previous run's files were lost
// when the service restarted and wiped /tmp — this copy lives on workspace disk).
//
// Purpose: prove the db-url-guard, as configured on the TEST Render service
// (PREVIEW_DB_HOST = test pooled host, PREVIEW_DB_NAME = moqawel_test),
// accepts ONLY the test database URL and rejects preview / production-shaped
// URLs. The guard itself is generic: it accepts whatever PREVIEW_DB_HOST /
// PREVIEW_DB_NAME say. On the test service those point at the test DB, so the
// guard there accepts only the test URL. On the preview service they point at
// the preview DB. This script exercises the TEST configuration.
//
// NO real secrets: the password below is FABRICATED and never existed.
// Only public host / database names appear. No network access, no DB contact.
// Usage: node guard-explicit-check.mjs   (run from the app working copy root)
// Exit 0 iff all 7 cases behave as expected.

import { assertPreviewDatabaseUrl } from '/home/hatch/workspace/moqawel-redesign/moqawel-pro/scripts/db-url-guard.mjs';

// --- Test-environment "expected" values (public identifiers only) ---
const TEST_POOLER_HOST = 'ep-blue-cake-bh0hsshj-pooler.c-10.eu-central-1.aws.neon.tech';
const TEST_DIRECT_HOST = 'ep-blue-cake-bh0hsshj.c-10.eu-central-1.aws.neon.tech';
const TEST_DB = 'moqawel_test';

// --- Preview identifiers (public, from the records — never contacted) ---
const PREVIEW_POOLER_HOST = 'ep-calm-king-bgzeamju-pooler.c-9.eu-central-1.aws.neon.tech';
const PREVIEW_DB = 'neondb';

// --- Fabricated production-shaped identifiers (invented, never existed) ---
const FAKE_PROD_HOST = 'ep-fakeprod-00000000-pooler.c-1.eu-central-1.aws.neon.tech';
const FAKE_PROD_DB = 'moqawel_prod';

const FAKE_PW = 'FABRICATED-PASSWORD-NOT-REAL';
const u = (host, db) => `postgresql://neondb_owner:${FAKE_PW}@${host}/${db}?sslmode=require`;

const envTest = { PREVIEW_DB_HOST: TEST_POOLER_HOST, PREVIEW_DB_NAME: TEST_DB, NODE_ENV: 'production' };
const envEmpty = {};

const cases = [
  { id: 'E1', expect: 'accept', env: envTest, url: u(TEST_POOLER_HOST, TEST_DB), label: 'test pooled URL' },
  { id: 'E2', expect: 'accept', env: envTest, url: u(TEST_DIRECT_HOST, TEST_DB), label: 'test direct URL' },
  { id: 'E3', expect: 'reject', env: envTest, url: u(PREVIEW_POOLER_HOST, PREVIEW_DB), label: 'preview URL (preview host + neondb)' },
  { id: 'E4', expect: 'reject', env: envTest, url: u(PREVIEW_POOLER_HOST, TEST_DB), label: 'preview host + test DB' },
  { id: 'E5', expect: 'reject', env: envTest, url: u(TEST_POOLER_HOST, PREVIEW_DB), label: 'test host + neondb' },
  { id: 'E6', expect: 'reject', env: envTest, url: u(FAKE_PROD_HOST, FAKE_PROD_DB), label: 'fabricated production-shaped URL' },
  { id: 'E7', expect: 'reject', env: envEmpty, url: u(TEST_POOLER_HOST, TEST_DB), label: 'missing env vars fail-closed' },
];

let pass = 0;
for (const c of cases) {
  let outcome;
  try {
    assertPreviewDatabaseUrl(c.url, c.env);
    outcome = 'accept';
  } catch (e) {
    outcome = 'reject';
  }
  const ok = outcome === c.expect;
  if (ok) pass++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.id} — ${c.label}: expected ${c.expect}, got ${outcome}`);
}
console.log(`\nExplicit guard check: ${pass}/${cases.length} ${pass === cases.length ? 'PASS' : 'FAIL'}`);
process.exitCode = pass === cases.length ? 0 : 1;
