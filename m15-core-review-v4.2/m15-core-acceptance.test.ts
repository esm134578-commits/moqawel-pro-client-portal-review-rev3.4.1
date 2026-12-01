// M1.5 core acceptance tests, v4.2 (SQL-level, no HTTP server).
//
// Runs the PROPOSED migration 0010_m15_core.sql (version 4.2) against
// embedded Postgres, after 0001-0009, and checks every design decision of
// the M1.5 core: roles, verified session context, RLS on the four tables,
// Bootstrap closure, audit identity, document transitions, created_by
// enforcement, append-only ledgers, and the grant matrix. Also checks the
// migration on a second database owned by a NON-superuser, non-BYPASSRLS
// owner (the setup-check shape), checks that a broken 0010 applies
// atomically (nothing left behind), and — new in v2 — session pinning
// (T25-T28), full create_company() on a NOBYPASSRLS owner (T29),
// mid-bootstrap failure rollback (T30), the narrowed mq_ops read (T31),
// request_hash collisions (T32), poisoned pre-migration state (T33),
// portability of this file itself (T34), and backup/restore compatibility
// (T35). New in v3: the fixed restore (T35 rewritten — no manual DELETE,
// session_issuer_keys excluded, 25 tables), session-key rotation on
// restore (T36), the exact allowed_transitions seed on restore (T37),
// the concurrent create_company same-key race (T38), concurrent
// revoke_other_sessions (T39), the actual in-transaction switch
// behaviour (T40), the session_user guards on the new functions (T41),
// register_user / change_user_password (T42), and the audit generic-plan
// regression (T43: 8 audit inserts on one backend, all must succeed).
// New in v4: T40 REWRITTEN — the v3 in-transaction switch (lock upgrade,
// succeeded) is now REFUSED 42501 by the locked-transaction guard
// (D-V4-01); and T44 — the guard on the revoke paths and the flag's
// transaction-locality. T01-T39, T41-T43 are unchanged from v3.
// New in v4.1: the v4 GUC flag is REPLACED by the per-backend registry
// (pg_temp.m15_locked_txn, armed by lock_active_membership(), read by
// m15_locked_txn_active(), enforced also by a BEFORE UPDATE OR DELETE
// trigger on sessions) — T40/T44/T25/T26/T13/T28 are unchanged (same
// 42501, same message) and must stay green. Adversarial registry tests
// T45-T67 (forged/cleared GUC values, GUC poison across transactions,
// SET ROLE games, cross-connection blocking, COMMIT/ROLLBACK locality,
// squat, DELETE/DROP/TRUNCATE/DISCARD, savepoint sandwich, double lock,
// trigger bypass, helper grants, registry ownership, lock_timeout,
// ordinary transactions, temp-table rollback, GUC-free definitions,
// concurrent locks, expiry). Review findings: T68 (M1 guard after SET
// ROLE, with a temporary grant — proves the guard, not the grant), T69
// (M3 submitted-certificate totals frozen), T70-T71 (M4 advisory lock
// and proof-verified keeper), T72 (M6 closed-custody triggers), T73
// (L2 Section L additions, asserted as tests), T74 (L3 chat sender).
// New in v4.2: D-V4-01-R1 ROOT FIX — the guard no longer rests on the
// temp-table registry alone. lock_active_membership() ALSO takes a
// transaction-scoped advisory lock (class key 727273, per-transaction key
// derived from the current xid), and m15_locked_txn_active() re-derives
// locked state from pg_locks (classid-only check) OR the registry row.
// T56 is REWRITTEN: DISCARD TEMP no longer bypasses the guard (its v4.1
// expectation is superseded by this fix). T57 is UNCHANGED (a ROLLBACK TO
// a pre-lock savepoint releases the advisory lock too, with the work
// undone — same semantics, probe P07b). New adversarial tests T75–T83:
// RESET ALL / RESET ROLE / SET ROLE games after the lock (T75), role games
// BEFORE the lock (T76), registry and pg_locks tamper attempts (T77),
// savepoint sandwiching on the new layer (T78), second-connection timing
// and same-session concurrent locks (T79), no leaked guard state on a
// FRESH connection and on the SAME pooled connection (T80), advisory-layer
// independence and classid specificity (T81), the sessions trigger after
// DISCARD TEMP (T82), and the §L advisory self-checks (T83). T01–T55 and
// T57–T74 are unchanged from v4.1 and must stay green, EXCEPT T10: one
// line is UPDATED (the approved -> paid update now sets paid_by, as the
// new paid-needs-payer CHECK requires — see T88); its intent (the
// transition is allowed) is unchanged.
// New in v4.2, Worker 2 (H2 cert:pay, M1 §4.4.3 — the v4.1 open decision
// is CLOSED): tests T84–T91. The permission catalog and role assignment
// (T84), the paid_by column and the two CHECKs (T85), the two-user
// approve-then-pay happy path at SQL level (T86), payer = approver
// refused (T87), paid without a payer refused (T88), payment of an
// unapproved certificate refused (T89), pay-twice refused (T90), and
// the at-apply-time propagation of cert:pay to explicit cert:approve
// holders (T91). The HTTP 403s (pay without cert:pay; pay by the
// approver) and the HTTP 409s (pay of an unapproved / already-paid
// certificate) are covered by the companion server-integration test in
// apps/api/tests/contracts.test.ts — this file has no HTTP server, so it
// asserts the database layer the server relies on.
// T06/T29 now assert EXACTLY 83 role_permissions rows per company (H1:
// v4 silently seeded 42 of 83 on a NOBYPASSRLS owner); T23 asserts 22
// policies (H1 adds company_roles_bootstrap_select). L1 is fixed by
// inspection (the race is not constructible deterministically).
//
// HOW TO RUN (from the repository root; no developer-machine paths):
//   1. Copy THIS file to apps/api/tests/m15-core-acceptance.test.ts
//      (temporary — remove it again after the run; see step 4).
//   2. Run, pointing at the proposed migration file:
//        MQ_M15_MIGRATION=/path/to/0010_m15_core.sql \
//        MQ_M15_MIGRATION_SHA256=<sha256 from the package MANIFEST> \
//        node --import tsx --test apps/api/tests/m15-core-acceptance.test.ts
//      (The SHA-256 variable is optional; when set, the test asserts the
//      file it loaded matches it, so a stale copy cannot pass silently.
//      When MQ_M15_MIGRATION is unset, the test uses
//      <repo>/db/migrations/0010_m15_core.sql — the state after the
//      migration has been created in the repo.)
//   3. Full suite (same command the repo uses):
//        npm test
//      (This file is excluded from the committed suite: it is copied in
//      only for a review run, then removed.)
//   4. After the run, remove the temporary copy and verify the working
//      copy is back to its prior state (no 0010 file in db/migrations/,
//      no test file left in apps/api/tests/).
//
// ENVIRONMENT VARIABLES (all optional; defaults shown):
//   MQ_M15_REPO             Repo root. Default: resolved from this file's
//                           location (apps/api/tests/ -> three levels up).
//                           Never a hardcoded developer path.
//   MQ_M15_MIGRATION        The proposed 0010 file to test. Default:
//                           <repo>/db/migrations/0010_m15_core.sql.
//   MQ_M15_MIGRATION_SHA256 Expected SHA-256 of that file; asserted when set.
//   MQ_M15_PORT             Main embedded cluster port. Default 54361.
//   MQ_M15_PORT2            NOBYPASSRLS-owner cluster port. Default 54362.
//   MQ_M15_PORT3            Poison-state cluster port (T33). Default 54363.
//   NODE_ENV                Must NOT be 'production' while running (the
//                           db-url guard refuses loopback URLs otherwise).
// REQUIREMENTS: Node 24 (tsx is a devDependency), PostgreSQL 18 embedded
//   binaries (embedded-postgres, bundled 18.7), and a machine user able to
//   create the 'postgres' OS user when run as root (the harness does that
//   itself via createPostgresUser).
// CLEANUP: every embedded cluster, client, temp migration dir and temp
//   database dir is removed in test.after through guarded cleanup (each
//   step in its own try/catch), and test.before cleans up after itself on
//   setup failure — so a failed run leaks nothing. Temp dirs use
//   os.tmpdir(), never a hardcoded /tmp path (os.tmpdir() IS /tmp on this
//   machine, but the code does not assume it).
//
// Canonical copy lives in the review package v4.2:
//   <goals>/moqawel-pro-continuation/files/moqawel-pro-M15-core-review-20261201-v4.2/
// This file is run from a TEMPORARY copy in apps/api/tests/ and removed
// afterwards; the package copy is the reference.
import test from 'node:test'; import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres'; import pg from 'pg';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { migrate } from '../../../scripts/migrate.mjs';
import { backup, restore, tableDigest } from '../../../scripts/backup.mjs';

// Paths resolved from THIS file's location (portable) or documented env vars.
const TEST_FILE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.env.MQ_M15_REPO ?? path.resolve(TEST_FILE_DIR, '..', '..', '..');
const MIGRATION_FILE = process.env.MQ_M15_MIGRATION ?? path.join(REPO, 'db', 'migrations', '0010_m15_core.sql');
const MIGRATION_SHA256 = process.env.MQ_M15_MIGRATION_SHA256 ?? null;
const port = Number(process.env.MQ_M15_PORT ?? 54361);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-m15-pg-'));
const epg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port, persistent: false, createPostgresUser: typeof process.getuid === 'function' && process.getuid() === 0 });
// Second cluster for the non-superuser owner: on one cluster, mq_app already
// exists (created by the superuser), so a second owner could never get ADMIN
// on it and 0009's GRANT would fail with 42501. A fresh Neon project is its
// own cluster, where the owner creates mq_app itself and holds ADMIN — so
// the towner database lives on its own embedded instance (port 54362).
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-m15b-pg-')); const port2 = Number(process.env.MQ_M15_PORT2 ?? 54362);
const epg2 = new EmbeddedPostgres({ databaseDir: dir2, user: 'postgres', password: 'pw', port: port2, persistent: false, createPostgresUser: typeof process.getuid === 'function' && process.getuid() === 0 });
const port3 = Number(process.env.MQ_M15_PORT3 ?? 54363);
const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-m15c-pg-'));
const epg3 = new EmbeddedPostgres({ databaseDir: dir3, user: 'postgres', password: 'pw', port: port3, persistent: false, createPostgresUser: typeof process.getuid === 'function' && process.getuid() === 0 });
const mainUrl = `postgres://postgres:pw@127.0.0.1:${port}/postgres`;
const townerUrl = `postgres://towner:towner-pw@127.0.0.1:${port2}/m15b`;
const atomicUrl = `postgres://postgres:pw@127.0.0.1:${port}/m15atomic`;
const restoreUrl = `postgres://postgres:pw@127.0.0.1:${port}/m15restore`;
const poisonUrl = `postgres://postgres:pw@127.0.0.1:${port3}/postgres`;
const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-m15-mig-'));
const migDir9 = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-m15-mig9-'));
const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-m15-backup-'));
// Third cluster (epg3, port 54363) is used ONLY by T33 (poisoned
// pre-migration state): those cases create cluster-wide roles (a SUPERUSER
// mq_server, an intruder member of mq_app) which must not pollute the two
// main clusters.

const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const randToken = () => crypto.randomBytes(32).toString('hex');

let owner: pg.Client;          // superuser (postgres) on the main DB
let srv: pg.Client;            // mq_server on the main DB
let towner: pg.Client;         // non-superuser owner on m15b
let townerSrv: pg.Client;      // mq_server on m15b
let root2: pg.Client;          // superuser on the towner cluster (setup)
let root2m: pg.Client;         // superuser connected to m15b (raw counts)
let u1: string, u2: string, u3: string;
let s1: any, s2: any, s3: any;  // sessions { token, hash, id }
let A: string, B: string;       // company ids
let projA: string, projB: string, contractA: string, certA: string;
let expApprove: string, expReject: string, expVoid: string, expDraft: string;

let failed = false; let setupDone = false;
test.afterEach((t) => { if (t.passed === false) failed = true; });

// --- helpers ---------------------------------------------------------------
async function mkSession(c: pg.Client, userId: string) {
  const token = randToken(); const hash = sha(token);
  const id = (await c.query(`SELECT public.create_session($1, $2, now() + interval '12 hours') AS id`, [hash, userId])).rows[0].id;
  return { token, hash, id };
}
// Tenant transaction exactly as the companion server change will do it:
// BEGIN, session hash (SET LOCAL), lock_timeout, lock_active_membership(),
// SET LOCAL ROLE mq_app, work, COMMIT. Rolls back on any error.
async function tenantTx(c: pg.Client, hash: string, fn: (c: pg.Client, role: string) => Promise<any>) {
  await c.query('BEGIN');
  try {
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [hash]);
    await c.query(`SET LOCAL lock_timeout = '5s'`);
    const role = (await c.query(`SELECT public.lock_active_membership() AS role`)).rows[0].role;
    await c.query('SET LOCAL ROLE mq_app');
    const out = await fn(c, role);
    await c.query('COMMIT');
    return out;
  } catch (e) { try { await c.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
}
// Server-side transaction (mq_server, session hash set, no SET ROLE).
async function serverTx(c: pg.Client, hash: string, fn: (c: pg.Client) => Promise<any>) {
  await c.query('BEGIN');
  try {
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [hash]);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) { try { await c.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
}
async function rejectsWith(p: Promise<any>, code: string) {
  let err: any = null;
  try { await p; } catch (e) { err = e; }
  assert.ok(err, `expected rejection with ${code}, got success`);
  assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
  return err;
}

// Guarded cleanup (v2): every step independent, so one failing stop/end
// can never abort the rest. Used by test.after and by test.before on
// setup failure.
async function endQuietly(p: Promise<any>) { try { await p; } catch { /* cleanup must not mask the real error */ } }
async function cleanupAll() {
  for (const c of [srv, owner, towner, townerSrv, root2, root2m]) { if (c) await endQuietly(c.end()); }
  await endQuietly(epg.stop()); await endQuietly(epg2.stop()); await endQuietly(epg3.stop());
  for (const d of [dir, dir2, dir3, migDir, migDir9, backupDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
}

test.before(async () => {
  try {
  // Build a temp migrations dir: 0001-0009 from the repo + proposed 0010.
  // The 0010 file comes from MQ_M15_MIGRATION (or the repo default) — the
  // file actually tested, never an old copy. Its SHA-256 is printed and,
  // when MQ_M15_MIGRATION_SHA256 is set, asserted, so the run proves
  // which file it exercised.
  assert.ok(fs.existsSync(MIGRATION_FILE), `proposed migration not found: ${MIGRATION_FILE}`);
  const migSha = crypto.createHash('sha256').update(fs.readFileSync(MIGRATION_FILE)).digest('hex');
  console.log(`M15: testing migration file ${MIGRATION_FILE} sha256=${migSha}`);
  if (MIGRATION_SHA256) assert.equal(migSha, MIGRATION_SHA256, 'migration file SHA-256 mismatch (stale copy?)');
  assert.equal(path.basename(MIGRATION_FILE), '0010_m15_core.sql');
  for (const f of fs.readdirSync(path.join(REPO, 'db/migrations')).filter((f) => f.endsWith('.sql') && f !== '0010_m15_core.sql').sort()) {
    fs.copyFileSync(path.join(REPO, 'db/migrations', f), path.join(migDir, f));
    fs.copyFileSync(path.join(REPO, 'db/migrations', f), path.join(migDir9, f));
  }
  assert.deepEqual(fs.readdirSync(migDir9).sort(), ['0001_foundation.sql', '0002_sessions_projects.sql', '0003_files_chat.sql', '0004_roles_edit_delete.sql', '0005_contracts_boq_certificates.sql', '0006_expenses_custody.sql', '0007_no_self_approval_owed.sql', '0008_stock.sql', '0009_app_role_membership.sql']);
  fs.copyFileSync(MIGRATION_FILE, path.join(migDir, '0010_m15_core.sql'));
  await epg.initialise(); await epg.start();
  await epg2.initialise(); await epg2.start();
  await epg3.initialise(); await epg3.start();
  owner = new pg.Client({ connectionString: mainUrl }); await owner.connect();
  await owner.query(`CREATE DATABASE m15atomic OWNER postgres`);
  // Non-superuser owner for the portability database (the setup-check shape),
  // on its own cluster so it creates mq_app itself (see the note above).
  root2 = new pg.Client({ connectionString: `postgres://postgres:pw@127.0.0.1:${port2}/postgres` }); await root2.connect();
  await root2.query(`CREATE ROLE towner LOGIN PASSWORD 'towner-pw' NOSUPERUSER CREATEROLE CREATEDB NOBYPASSRLS`);
  await root2.query(`CREATE DATABASE m15b OWNER towner`);
  root2m = new pg.Client({ connectionString: `postgres://postgres:pw@127.0.0.1:${port2}/m15b` }); await root2m.connect();
  // Apply 0001-0010 on both databases through the real migrate() path.
  assert.deepEqual(await migrate(mainUrl, migDir), ['0001_foundation.sql', '0002_sessions_projects.sql', '0003_files_chat.sql', '0004_roles_edit_delete.sql', '0005_contracts_boq_certificates.sql', '0006_expenses_custody.sql', '0007_no_self_approval_owed.sql', '0008_stock.sql', '0009_app_role_membership.sql', '0010_m15_core.sql']);
  assert.deepEqual(await migrate(townerUrl, migDir), ['0001_foundation.sql', '0002_sessions_projects.sql', '0003_files_chat.sql', '0004_roles_edit_delete.sql', '0005_contracts_boq_certificates.sql', '0006_expenses_custody.sql', '0007_no_self_approval_owed.sql', '0008_stock.sql', '0009_app_role_membership.sql', '0010_m15_core.sql']);
  // Test-only passwords for the application/operator roles (local ephemeral
  // DBs). Roles are cluster-scoped, so each cluster needs its own ALTER.
  await owner.query(`ALTER ROLE mq_server LOGIN PASSWORD 'mq-server-pw'`);
  await owner.query(`ALTER ROLE mq_ops LOGIN PASSWORD 'mq-ops-pw'`);
  await root2.query(`ALTER ROLE mq_server LOGIN PASSWORD 'mq-server-pw'`);
  await root2.query(`ALTER ROLE mq_ops LOGIN PASSWORD 'mq-ops-pw'`);
  srv = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await srv.connect();
  towner = new pg.Client({ connectionString: townerUrl }); await towner.connect();
  townerSrv = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port2}/m15b` }); await townerSrv.connect();
  // Users + sessions.
  u1 = (await owner.query(`insert into users(phone, full_name, password_hash) values('+200000000011','علي','x') returning id`)).rows[0].id;
  u2 = (await owner.query(`insert into users(phone, full_name, password_hash) values('+200000000012','سارة','x') returning id`)).rows[0].id;
  u3 = (await owner.query(`insert into users(phone, full_name, password_hash) values('+200000000013','عمر','x') returning id`)).rows[0].id;
  s1 = await mkSession(srv, u1); s2 = await mkSession(srv, u2); s3 = await mkSession(srv, u3);
  // Companies through the only application entry point.
  // create_company reads the creator from app.session_token_hash, so the
  // calls run inside a server transaction with the hash set (as the real
  // server flow does).
  const ca = await serverTx(srv, s1.hash, async (c) => (await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة أ', null, 'EGP', 'key-a-1'])).rows[0]);
  A = ca.company_id; assert.equal(ca.duplicate, false);
  const cb = await serverTx(srv, s2.hash, async (c) => (await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة ب', null, 'EGP', 'key-b-1'])).rows[0]);
  B = cb.company_id; assert.equal(cb.duplicate, false);
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s2.hash, B]);
  // u1 is also a project_manager in B (cross-company user, for switch tests).
  await owner.query(`insert into memberships(user_id, company_id, role) values($1,$2,'project_manager')`, [u1, B]);
  // Seed data through tenant transactions (the real application path).
  projA = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into projects(company_id, code, name, created_by) values($1,'A-1','مشروع أ',$2) returning id`, [A, u1])).rows[0].id);
  projB = await tenantTx(srv, s2.hash, async (c) => (await c.query(`insert into projects(company_id, code, name, created_by) values($1,'B-1','مشروع ب',$2) returning id`, [B, u2])).rows[0].id);
  contractA = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into contracts(company_id, project_id, number, title, created_by) values($1,$2,'C-1','عقد أ',$3) returning id`, [A, projA, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update contracts set status='active' where id=$1`, [contractA]); });
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into boq_items(company_id, contract_id, item_no, description, unit, qty, unit_price) values($1,$2,'1','بند','م3',100,1000)`, [A, contractA]); });
  certA = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into payment_certificates(company_id, contract_id, seq, period_end, created_by) values($1,$2,1,'2026-11-30',$3) returning id`, [A, contractA, u1])).rows[0].id);
  const mkExp = async (desc: string) => tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into expenses(company_id, project_id, expense_date, amount, category, description, created_by) values($1,$2,'2026-11-01',500,'materials',$3,$4) returning id`, [A, projA, desc, u1])).rows[0].id);
  expApprove = await mkExp('مصروف للاعتماد'); expReject = await mkExp('مصروف للرفض');
  expVoid = await mkExp('مصروف للإلغاء'); expDraft = await mkExp('مصروف مسودة');
  setupDone = true;
  } catch (e) { await cleanupAll(); throw e; }
});

test.after(async () => {
  await cleanupAll();
  if (!failed && setupDone) process.exitCode = 0;
});

// --- T01: migration applied + re-run is a no-op -----------------------------
test('M15-T01: 0010 is recorded and migrate() is a no-op on re-run', async () => {
  const rows = (await owner.query(`select name from schema_migrations order by name`)).rows.map((r: any) => r.name);
  assert.deepEqual(rows, ['0001_foundation.sql', '0002_sessions_projects.sql', '0003_files_chat.sql', '0004_roles_edit_delete.sql', '0005_contracts_boq_certificates.sql', '0006_expenses_custody.sql', '0007_no_self_approval_owed.sql', '0008_stock.sql', '0009_app_role_membership.sql', '0010_m15_core.sql']);
  assert.deepEqual(await migrate(mainUrl, migDir), []);
  const townerRows = (await towner.query(`select count(*)::int n from schema_migrations`)).rows[0].n;
  assert.equal(townerRows, 10);
});

// --- T02: roles ---------------------------------------------------------------
test('M15-T02: roles have the least-privilege attributes (all six, all roles)', async () => {
  const r = (await owner.query(`select rolname, rolcanlogin, rolinherit, rolbypassrls, rolcreaterole, rolcreatedb, rolsuper from pg_roles where rolname in ('mq_app','mq_server','mq_ops') order by rolname`)).rows;
  const byName = Object.fromEntries(r.map((x: any) => [x.rolname, x]));
  // v2: every attribute asserted for every role (v1 checked a subset).
  for (const name of ['mq_app', 'mq_server', 'mq_ops']) {
    assert.equal(byName[name].rolsuper, false, name + ' must not be superuser');
    assert.equal(byName[name].rolbypassrls, false, name + ' must not bypass RLS');
    assert.equal(byName[name].rolcreatedb, false, name + ' must not create databases');
    assert.equal(byName[name].rolcreaterole, false, name + ' must not create roles');
    assert.equal(byName[name].rolinherit, false, name + ' must not inherit');
  }
  assert.equal(byName.mq_app.rolcanlogin, false);
  assert.equal(byName.mq_server.rolcanlogin, true);
  assert.equal(byName.mq_ops.rolcanlogin, true);
  // Exact membership matrix.
  const m = (await owner.query(`select pg_get_userbyid(member) m, admin_option, inherit_option, set_option from pg_auth_members where roleid='mq_server'::regrole`)).rows;
  assert.equal(m.length, 0, 'mq_server must have no members');
  const mo = (await owner.query(`select pg_get_userbyid(member) m from pg_auth_members where roleid='mq_ops'::regrole`)).rows;
  assert.equal(mo.length, 0, 'mq_ops must have no members');
  const g = (await owner.query(`select pg_get_userbyid(member) m, admin_option, inherit_option, set_option from pg_auth_members where roleid='mq_app'::regrole and member='mq_server'::regrole`)).rows;
  assert.equal(g.length, 1); assert.equal(g[0].admin_option, false); assert.equal(g[0].inherit_option, false); assert.equal(g[0].set_option, true);
  // Distinct members of mq_app are exactly {the applying owner, mq_server}.
  // (On Neon the owner may hold mq_app through two grants; the DISTINCT set
  // is what matters, and the owner's row options are NOT asserted — see
  // the migration header note.)
  const members = (await owner.query(`select distinct pg_get_userbyid(member) m from pg_auth_members where roleid='mq_app'::regrole order by 1`)).rows.map((x: any) => x.m);
  assert.deepEqual(members, ['mq_server', 'postgres']);
  // mq_server is a member of nothing but mq_app; mq_ops / mq_app of nothing.
  assert.equal((await owner.query(`select count(*)::int n from pg_auth_members where member='mq_server'::regrole and roleid <> 'mq_app'::regrole`)).rows[0].n, 0);
  assert.equal((await owner.query(`select count(*)::int n from pg_auth_members where member in ('mq_ops'::regrole, 'mq_app'::regrole)`)).rows[0].n, 0);
  // No ADMIN OPTION anywhere on a mq_server / mq_ops membership — on this
  // (superuser-owned) cluster. On a non-superuser owner cluster the owner
  // holds an ADMIN-only automatic creator membership in mq_server/mq_ops;
  // that shape is asserted in T21, not here.
  assert.equal((await owner.query(`select count(*)::int n from pg_auth_members where (member in ('mq_server'::regrole, 'mq_ops'::regrole) or roleid in ('mq_server'::regrole, 'mq_ops'::regrole)) and admin_option`)).rows[0].n, 0);
});

// --- T03: verified session context --------------------------------------------
test('M15-T03: verified_company_id / verified_user_id fail closed', async () => {
  const as = async (hash: string | null) => {
    const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
    try {
      await c.query('BEGIN');
      if (hash) await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [hash]);
      const r = await c.query(`SELECT public.verified_user_id() u, public.verified_company_id() co`);
      await c.query('COMMIT');
      return r.rows[0];
    } finally { await c.end(); }
  };
  assert.deepEqual(await as(null), { u: null, co: null });
  assert.deepEqual(await as('deadbeef'.repeat(8)), { u: null, co: null });
  assert.deepEqual(await as(s1.hash), { u: u1, co: A });
  assert.deepEqual(await as(s3.hash), { u: u3, co: null }); // valid session, no company
  // Expired session.
  const exp = await mkSession(srv, u1);
  await owner.query(`update sessions set expires_at = now() - interval '1 hour' where id=$1`, [exp.id]);
  assert.deepEqual(await as(exp.hash), { u: null, co: null });
  // Revoked session.
  const rev = await mkSession(srv, u1);
  await srv.query(`SELECT public.revoke_session_by_hash($1)`, [rev.hash]);
  assert.deepEqual(await as(rev.hash), { u: null, co: null });
  // Suspended membership: company NULL, user still verified.
  await owner.query(`update memberships set status='suspended' where user_id=$1 and company_id=$2`, [u1, A]);
  assert.deepEqual(await as(s1.hash), { u: u1, co: null });
  await owner.query(`update memberships set status='active' where user_id=$1 and company_id=$2`, [u1, A]);
  assert.deepEqual(await as(s1.hash), { u: u1, co: A });
});

// --- T04/T05: isolation + forgery ----------------------------------------------
test('M15-T04: two-company isolation through tenant transactions', async () => {
  const listA = await tenantTx(srv, s1.hash, async (c) => (await c.query(`select code from projects order by code`)).rows.map((r: any) => r.code));
  assert.deepEqual(listA, ['A-1']);
  const listB = await tenantTx(srv, s2.hash, async (c) => (await c.query(`select code from projects order by code`)).rows.map((r: any) => r.code));
  assert.deepEqual(listB, ['B-1']);
  // Cross-company insert is rejected by RLS (WITH CHECK).
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into projects(company_id, code, name, created_by) values($1,'X-1','x',$2)`, [B, u1]); }), '42501');
  // Cross-company read by id returns nothing (404-equivalent at SQL level).
  const seen = await tenantTx(srv, s1.hash, async (c) => (await c.query(`select id from projects where id=$1`, [projB])).rows.length);
  assert.equal(seen, 0);
});

test('M15-T05: session forgery and the old app.company_id variable are inert', async () => {
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    // Forged hash: nothing visible.
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, ['a'.repeat(64)]);
    await c.query('SET LOCAL ROLE mq_app');
    assert.equal((await c.query(`select count(*)::int n from projects`)).rows[0].n, 0);
    await c.query('ROLLBACK');
    // Old variable, no hash: the policies do not read app.company_id at all.
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.company_id', $1, true)`, [A]);
    await c.query('SET LOCAL ROLE mq_app');
    assert.equal((await c.query(`select count(*)::int n from projects`)).rows[0].n, 0);
    await c.query('ROLLBACK');
    // Old variable set to B plus a valid A session: still only A.
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query(`SELECT set_config('app.company_id', $1, true)`, [B]);
    await c.query('SET LOCAL ROLE mq_app');
    assert.deepEqual((await c.query(`select code from projects`)).rows.map((r: any) => r.code), ['A-1']);
    await c.query('ROLLBACK');
  } finally { await c.end(); }
});

// --- T06: Bootstrap / create_company -------------------------------------------
test('M15-T06: create_company seeds, claims, idempotency; direct paths closed', async () => {
  // Roles seeded: 10 system roles for each company.
  assert.equal((await owner.query(`select count(*)::int n from company_roles where company_id=$1`, [A])).rows[0].n, 10);
  assert.equal((await owner.query(`select count(*)::int n from company_roles where company_id=$1`, [B])).rows[0].n, 10);
  // v4.1 (H1): EXACTLY 83 permission rows — 42 base + 16 contract/cert
  // + 15 expense/custody + 10 stock. v4 asserted only "> 0", which
  // passed with 42 on a NOBYPASSRLS owner (the seed reads saw no roles).
  assert.equal((await owner.query(`select count(*)::int n from role_permissions where company_id=$1`, [A])).rows[0].n, 83);
  assert.equal((await owner.query(`select count(*)::int n from role_permissions where company_id=$1`, [B])).rows[0].n, 83);
  // Owner membership + audit row exist.
  assert.equal((await owner.query(`select role from memberships where user_id=$1 and company_id=$2`, [u1, A])).rows[0].role, 'owner');
  assert.equal((await owner.query(`select count(*)::int n from audit_log where action='company.create' and company_id=$1 and actor_user_id=$2`, [A, u1])).rows[0].n, 1);
  // No committed claim rows remain.
  assert.equal((await owner.query(`select count(*)::int n from bootstrap_claims`)).rows[0].n, 0);
  // Same key + same payload -> same company, duplicate=true.
  const dup = await serverTx(srv, s1.hash, async (c) => (await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة أ', null, 'EGP', 'key-a-1'])).rows[0]);
  assert.equal(dup.company_id, A); assert.equal(dup.duplicate, true);
  assert.equal((await owner.query(`select count(*)::int n from companies`)).rows[0].n, 2);
  // Same key + different payload -> 409 (23505).
  await rejectsWith(serverTx(srv, s1.hash, async (c) => { await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة أخرى', null, 'EGP', 'key-a-1']); }), '23505');
  // No key -> rejected.
  await rejectsWith(serverTx(srv, s1.hash, async (c) => { await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة ج', null, 'EGP', null]); }), '23514');
  // No session -> rejected.
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try { await rejectsWith(c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة ج', null, 'EGP', 'key-c-1']), '42501'); } finally { await c.end(); }
  // Direct INSERT into companies as mq_server -> 42501 (no grant).
  await rejectsWith(serverTx(srv, s1.hash, async (cc) => { await cc.query(`insert into companies(name_ar) values('مباشرة')`); }), '42501');
  // create_company as the owner itself -> refused by the session_user guard.
  await rejectsWith(owner.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة ج', null, 'EGP', 'key-c-2']), '42501');
  // Direct company insert as owner seeds roles only (no membership, no audit).
  const oc = (await owner.query(`insert into companies(name_ar) values('شركة مالك') returning id`)).rows[0].id;
  assert.equal((await owner.query(`select count(*)::int n from company_roles where company_id=$1`, [oc])).rows[0].n, 10);
  assert.equal((await owner.query(`select count(*)::int n from role_permissions where company_id=$1`, [oc])).rows[0].n, 83); // direct owner insert seeds fully (superuser owner)
  assert.equal((await owner.query(`select count(*)::int n from memberships where company_id=$1`, [oc])).rows[0].n, 0);
  assert.equal((await owner.query(`select count(*)::int n from audit_log where action='company.create' and company_id=$1`, [oc])).rows[0].n, 0);
  assert.equal((await owner.query(`select count(*)::int n from bootstrap_claims`)).rows[0].n, 0);
});

// --- T07: seed functions --------------------------------------------------------
test('M15-T07: seed functions are not directly callable by application roles', async () => {
  await rejectsWith(serverTx(srv, s1.hash, async (c) => { await c.query(`SELECT public.seed_company_roles($1)`, [A]); }), '42501');
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`SELECT public.seed_company_roles($1)`, [A]); }), '42501');
  // ...but the trigger still seeds (proved by T06: 10 roles per company).
});

// --- T08: document transitions ---------------------------------------------------
test('M15-T08: allowed transitions pass, regressions and frozen edits fail', async () => {
  // Contracts: draft -> active -> closed; active -> draft rejected; closed frozen.
  const kc = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into contracts(company_id, project_id, number, title, created_by) values($1,$2,'C-9','عقد اختبار',$3) returning id`, [A, projA, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update contracts set status='active' where id=$1`, [kc]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update contracts set status='draft' where id=$1`, [kc]); }), '23514');
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update contracts set title='عقد معدل' where id=$1`, [kc]); }); // active: non-status edit allowed
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update contracts set status='closed' where id=$1`, [kc]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update contracts set title='بعد الإغلاق' where id=$1`, [kc]); }), '23514');
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update contracts set status='active' where id=$1`, [kc]); }), '23514');
  // Certificates: draft -> submitted -> approved -> paid; submitted -> draft (reject) allowed.
  const cc = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into payment_certificates(company_id, contract_id, seq, period_end, created_by) values($1,$2,2,'2026-12-31',$3) returning id`, [A, contractA, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='submitted', gross=1000, total=1000 where id=$1`, [cc]); });
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='draft', gross=null, total=null where id=$1`, [cc]); });
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='submitted', gross=1000, total=1000 where id=$1`, [cc]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='paid' where id=$1`, [cc]); }), '23514');
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='approved', approved_by=$2 where id=$1`, [cc, u2]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='draft' where id=$1`, [cc]); }), '23514');
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set gross=2000 where id=$1`, [cc]); }), '23514'); // approved: frozen
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='paid', paid_at=now(), paid_by=$2 where id=$1`, [cc, u1]); }); // v4.2 Worker 2 (T88): the paid-needs-payer CHECK requires paid_by (approved_by here is u2, so u1 is a valid payer)
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='approved' where id=$1`, [cc]); }), '23514');
  // Expenses: pending -> approved / rejected / voided only.
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='approved', approved_by=$2, approved_at=now() where id=$1`, [expApprove, u2]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='voided', void_reason='x', voided_by=$2 where id=$1`, [expApprove, u2]); }), '23514'); // F1: approved -> voided rejected
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='rejected' where id=$1`, [expApprove]); }), '23514');
  await rejectsWith(owner.query(`update expenses set amount=999 where id=$1`, [expApprove]), '23514'); // frozen, owner path
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='rejected', reject_reason='لا' where id=$1`, [expReject]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='approved', approved_by=$2 where id=$1`, [expReject, u2]); }), '23514');
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='voided', void_reason='x', voided_by=$2 where id=$1`, [expVoid, u1]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='pending' where id=$1`, [expVoid]); }), '23514');
  // DELETE: draft expense deletable by owner, approved expense not.
  await owner.query(`delete from expenses where id=$1`, [expDraft]);
  await rejectsWith(owner.query(`delete from expenses where id=$1`, [expApprove]), '23514');
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`delete from expenses where id=$1`, [expReject]); }), '42501'); // no DELETE grant
});

// --- T09: created_by --------------------------------------------------------------
test('M15-T09: created_by must be the verified session user', async () => {
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into projects(company_id, code, name, created_by) values($1,'A-9','x',$2)`, [A, u2]); }), '42501');
  const ok = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into projects(company_id, code, name, created_by) values($1,'A-9','x',$2) returning id`, [A, u1])).rows[0].id);
  assert.ok(ok);
  // Owner inserts are exempt (restore / setup-check probes).
  const oc = await owner.query(`insert into projects(company_id, code, name, created_by) values($1,'A-10','x',$2) returning id`, [A, u2]);
  assert.ok(oc.rows[0].id);
});

// --- T10: append-only ledgers -------------------------------------------------------
test('M15-T10: custody_entries and stock_movements are append-only', async () => {
  const k = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into custodies(company_id, holder_user_id, name, created_by) values($1,$2,'عهدة',$3) returning id`, [A, u1, u1])).rows[0].id);
  const e = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into custody_entries(company_id, custody_id, kind, amount, created_by) values($1,$2,'issue',100,$3) returning id`, [A, k, u1])).rows[0].id);
  await rejectsWith(owner.query(`update custody_entries set amount=200 where id=$1`, [e]), '23514');
  await rejectsWith(owner.query(`delete from custody_entries where id=$1`, [e]), '23514');
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update custody_entries set amount=200 where id=$1`, [e]); }), '42501');
  const w = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into warehouses(company_id, name, created_by) values($1,'مخزن',$2) returning id`, [A, u1])).rows[0].id);
  const it = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into stock_items(company_id, code, name, unit, created_by) values($1,'I-1','صنف','كيس',$2) returning id`, [A, u1])).rows[0].id);
  const m = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into stock_movements(company_id, warehouse_id, item_id, kind, qty, created_by) values($1,$2,$3,'receive',10,$4) returning id`, [A, w, it, u1])).rows[0].id);
  await rejectsWith(owner.query(`update stock_movements set qty=20 where id=$1`, [m]), '23514');
  await rejectsWith(owner.query(`delete from stock_movements where id=$1`, [m]), '23514');
});

// --- T11/T12: G-DB4 + certificate amounts --------------------------------------------
test('M15-T11: expenses_no_self_approval is validated, not NOT VALID', async () => {
  const c = (await owner.query(`select convalidated from pg_constraint where conname='expenses_no_self_approval'`)).rows[0];
  assert.equal(c.convalidated, true);
  await rejectsWith(tenantTx(srv, s1.hash, async (cc) => { await cc.query(`insert into expenses(company_id, expense_date, amount, category, description, created_by, approved_by, status) values($1,'2026-11-02',100,'materials','x',$2,$2,'approved')`, [A, u1]); }), '23514');
});

test('M15-T12: certificate amounts cannot be negative', async () => {
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into payment_certificates(company_id, contract_id, seq, period_end, gross, created_by) values($1,$2,9,'2026-12-31',-5,$3)`, [A, contractA, u1]); }), '23514');
  const ok = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into payment_certificates(company_id, contract_id, seq, period_end, gross, retention, total, created_by) values($1,$2,9,'2026-12-31',1000,0,1000,$3) returning id`, [A, contractA, u1])).rows[0].id);
  assert.ok(ok);
});

// --- T13: membership lock --------------------------------------------------------------
test('M15-T13: lock_active_membership serialises revocation', async () => {
  const role = await tenantTx(srv, s1.hash, async (_c, r) => r);
  assert.equal(role, 'owner');
  // Hold a tenant transaction open; a concurrent suspend must wait, then
  // hit lock_timeout (300ms here to keep the test fast).
  const holder = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder.connect();
  await holder.query('BEGIN');
  await holder.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
  await holder.query(`SELECT public.lock_active_membership()`);
  await holder.query('SET LOCAL ROLE mq_app');
  const suspender = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await suspender.connect();
  const t0 = Date.now();
  await suspender.query('BEGIN');
  await suspender.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
  await suspender.query(`SET LOCAL lock_timeout = '300ms'`);
  await rejectsWith(suspender.query(`update memberships set status='suspended' where user_id=$1 and company_id=$2`, [u1, A]), '55P03');
  assert.ok(Date.now() - t0 >= 250, 'lock wait should have taken ~300ms');
  await suspender.query('ROLLBACK'); await suspender.end();
  await holder.query('COMMIT'); await holder.end();
  // Now suspend for real: a fresh tenant transaction must fail at the lock.
  await owner.query(`update memberships set status='suspended' where user_id=$1 and company_id=$2`, [u1, A]);
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`select 1`); }), '42501');
  await owner.query(`update memberships set status='active' where user_id=$1 and company_id=$2`, [u1, A]);
  assert.equal(await tenantTx(srv, s1.hash, async (_c, r) => r), 'owner');
});

// --- T14: no session leakage across transactions ---------------------------------------
test('M15-T14: SET LOCAL context does not leak after COMMIT or ROLLBACK', async () => {
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query('SET LOCAL ROLE mq_app'); await c.query('ROLLBACK');
    assert.equal((await c.query(`SELECT current_setting('app.session_token_hash', true) v`)).rows[0].v, '');
    assert.equal((await c.query(`SELECT current_user u`)).rows[0].u, 'mq_server');
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query('SET LOCAL ROLE mq_app'); await c.query('COMMIT');
    assert.equal((await c.query(`SELECT current_setting('app.session_token_hash', true) v`)).rows[0].v, '');
    assert.equal((await c.query(`SELECT current_user u`)).rows[0].u, 'mq_server');
  } finally { await c.end(); }
});

// --- T15: session functions ----------------------------------------------------------------
test('M15-T15: session functions issue, verify, revoke, switch, and hide hashes', async () => {
  const s = await mkSession(srv, u1);
  const got = await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s.hash]);
  assert.equal(got.rows[0].user_id, u1); assert.equal(got.rows[0].active_company_id, null);
  // Switch company (member) then to a company the user is not in -> refused.
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s.hash, B]); // u1 is project_manager in B
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s.hash])).rows[0].active_company_id, B);
  const sOther = await mkSession(srv, u2);
  await rejectsWith(srv.query(`SELECT public.set_session_company($1,$2)`, [sOther.hash, A]), '42501'); // u2 is not in A
  // Tamper with the proof: verification fails.
  await owner.query(`update sessions set proof = '\\x00' where id=$1`, [s.id]);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s.hash]);
    assert.equal((await c.query(`SELECT public.verified_user_id() u`)).rows[0].u, null);
    await c.query('COMMIT');
  } finally { await c.end(); }
  // Revoke one session, revoke the others (u3, so u1's main session survives).
  const sKeep = await mkSession(srv, u1);
  await srv.query(`SELECT public.revoke_session_by_hash($1)`, [sKeep.hash]);
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [sKeep.hash])).rows.length, 0);
  const sA = await mkSession(srv, u3); const sB = await mkSession(srv, u3);
  await srv.query(`SELECT public.revoke_other_sessions($1)`, [sA.hash]);
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [sA.hash])).rows.length, 1);
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [sB.hash])).rows.length, 0);
  // Direct SELECT on sessions is denied for mq_server.
  await rejectsWith(srv.query(`select count(*) from sessions`), '42501');
});

// --- T16: mq_ops ---------------------------------------------------------------------------
test('M15-T16: mq_ops writes named system events only, reads system events only', async () => {
  const ops = new pg.Client({ connectionString: `postgres://mq_ops:mq-ops-pw@127.0.0.1:${port}/postgres` }); await ops.connect();
  try {
    await ops.query(`insert into audit_log(action) values('system.backup')`);
    await rejectsWith(ops.query(`insert into audit_log(company_id, actor_user_id, action) values($1,$2,'project.create')`, [A, u1]), '42501');
    await rejectsWith(ops.query(`insert into audit_log(action) values('ops.something')`), '42501');
    await rejectsWith(ops.query(`select count(*) from sessions`), '42501');
    await rejectsWith(ops.query(`insert into company_roles(company_id, key, name_ar) values($1,'x','y')`, [A]), '42501');
    // v2: mq_ops CAN read its own system row back (audit_log_ops_select,
    // system events only) — and NOTHING else.
    assert.equal((await ops.query(`select count(*)::int n from audit_log where action='system.backup'`)).rows[0].n, 1);
    assert.equal((await owner.query(`select count(*)::int n from audit_log where action='system.backup'`)).rows[0].n, 1);
    // Tenant rows are invisible (0 rows, not an error — no existence leak).
    assert.equal((await ops.query(`select count(*)::int n from audit_log where action='company.create'`)).rows[0].n, 0);
    assert.equal((await ops.query(`select count(*)::int n from audit_log where company_id=$1`, [A])).rows[0].n, 0);
    assert.equal((await ops.query(`select count(*)::int n from audit_log where actor_user_id=$1`, [u1])).rows[0].n, 0);
    assert.equal((await ops.query(`select count(*)::int n from audit_log`)).rows[0].n, 1, 'mq_ops must see exactly its one system row');
    // No UPDATE / DELETE / TRUNCATE on audit_log for mq_ops (no grants).
    await rejectsWith(ops.query(`update audit_log set action='x' where action='system.backup'`), '42501');
    await rejectsWith(ops.query(`delete from audit_log where action='system.backup'`), '42501');
    await rejectsWith(ops.query(`TRUNCATE audit_log`), '42501');
    assert.equal((await owner.query(`select count(*)::int n from audit_log where action='system.backup'`)).rows[0].n, 1);
  } finally { await ops.end(); }
});

// --- T17: audit trigger ----------------------------------------------------------------------
test('M15-T17: audit_insert_check enforces identity for application roles', async () => {
  // Matching identity: OK.
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into audit_log(company_id, actor_user_id, action, entity, entity_id) values($1,$2,'project.create','project','x')`, [A, u1]); });
  // Mismatched actor / company: rejected.
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into audit_log(company_id, actor_user_id, action) values($1,$2,'project.create')`, [A, u2]); }), '42501');
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into audit_log(company_id, actor_user_id, action) values($1,$2,'project.create')`, [B, u1]); }), '42501');
  // System event from an application role: rejected.
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into audit_log(action) values('system.backup')`); }), '42501');
  // Half identity: rejected.
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into audit_log(company_id, action) values($1,'project.create')`, [A]); }), '42501');
  // company.create without a live claim: rejected.
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into audit_log(company_id, actor_user_id, action, entity, entity_id) values($1,$2,'company.create','company','x')`, [A, u1]); }), '42501');
  // Append-only still holds (owner UPDATE/DELETE raise from 0001's trigger).
  await rejectsWith(owner.query(`update audit_log set action='x' where id=1`), 'P0001');
  await rejectsWith(owner.query(`delete from audit_log where id=1`), 'P0001');
});

// --- T18: grant matrix -------------------------------------------------------------------------
test('M15-T18: the grant matrix matches the design exactly', async () => {
  const q = async (role: string) => (await owner.query(`select table_name, privilege_type from information_schema.role_table_grants where table_schema='public' and grantee=$1 order by 1,2`, [role])).rows.map((r: any) => r.table_name + ':' + r.privilege_type);
  const app = await q('mq_app');
  for (const g of ['company_roles:SELECT', 'company_roles:INSERT', 'company_roles:DELETE', 'role_permissions:SELECT', 'role_permissions:INSERT', 'role_permissions:DELETE', 'memberships:SELECT', 'permissions:SELECT', 'audit_log:INSERT']) assert.ok(app.includes(g), 'mq_app missing ' + g);
  for (const g of ['companies:SELECT', 'users:SELECT', 'sessions:SELECT', 'login_attempts:SELECT', 'company_roles:UPDATE', 'memberships:INSERT', 'memberships:UPDATE']) assert.ok(!app.includes(g), 'mq_app must not have ' + g);
  const server = await q('mq_server');
  for (const g of ['users:SELECT', 'memberships:SELECT', 'memberships:INSERT', 'memberships:UPDATE', 'company_roles:SELECT', 'role_permissions:SELECT', 'permissions:SELECT', 'companies:SELECT', 'login_attempts:SELECT', 'login_attempts:INSERT', 'login_attempts:UPDATE', 'audit_log:SELECT', 'audit_log:INSERT']) assert.ok(server.includes(g), 'mq_server missing ' + g);
  for (const g of ['sessions:SELECT', 'companies:INSERT', 'company_roles:INSERT', 'role_permissions:INSERT', 'projects:SELECT', 'expenses:SELECT', 'schema_migrations:SELECT', 'bootstrap_claims:SELECT', 'session_issuer_keys:SELECT']) assert.ok(!server.includes(g), 'mq_server must not have ' + g);
  const ops = await q('mq_ops');
  assert.deepEqual(ops.sort(), ['audit_log:INSERT', 'audit_log:SELECT']);
  // v2: mq_ops holds USAGE on exactly one sequence (audit_log_id_seq) and
  // EXECUTE on NO function at all (enumerated, not sampled).
  const opsSeq = (await owner.query(`select object_name from information_schema.role_usage_grants where grantee='mq_ops' and object_schema='public' and object_type='SEQUENCE' order by 1`)).rows.map((r: any) => r.object_name);
  assert.deepEqual(opsSeq, ['audit_log_id_seq']);
  // v2: mq_ops holds EXECUTE on NO non-extension function. pgcrypto
  // extension functions are excluded: they are pure (no database access)
  // and the application calls gen_random_bytes() directly, so PUBLIC
  // execute on them must stay. The seven application trigger functions
  // are revoked from PUBLIC by the migration (Section K) — trigger
  // firing needs no EXECUTE privilege — and the dangerous DEFINER
  // functions were already revoked in v1; T06/T29 prove the flows
  // still work.
  assert.equal((await owner.query(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and has_function_privilege('mq_ops', p.oid, 'EXECUTE') and not exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.refclassid='pg_extension'::regclass and d.deptype='e')`)).rows[0].n, 0, 'mq_ops must hold EXECUTE on no non-extension function');
  // And no table grant at all on the owner-only tables, for any app role.
  for (const role of ['mq_app', 'mq_server', 'mq_ops']) {
    assert.equal((await owner.query(`select count(*)::int n from information_schema.role_table_grants where table_schema='public' and table_name in ('bootstrap_claims','company_creation_requests','session_issuer_keys') and grantee=$1`, [role])).rows[0].n, 0, role + ' must hold no grant on owner-only tables');
  }
  // Function EXECUTE: verified_* to app roles; session functions to mq_server only; seeds to nobody.
  const hasExec = async (fn: string, role: string) => (await owner.query(`select has_function_privilege($1, $2, 'EXECUTE') h`, [fn, role])).rows[0].h;
  assert.equal(await hasExec('mq_app', 'public.verified_company_id()'), true);
  assert.equal(await hasExec('mq_app', 'public.verified_user_id()'), true);
  assert.equal(await hasExec('mq_app', 'public.create_company(text, text, text, text)'), false);
  assert.equal(await hasExec('mq_app', 'public.get_session_by_hash(text)'), false);
  assert.equal(await hasExec('mq_server', 'public.create_company(text, text, text, text)'), true);
  assert.equal(await hasExec('mq_server', 'public.get_session_by_hash(text)'), true);
  assert.equal(await hasExec('mq_server', 'public.lock_active_membership()'), true);
  assert.equal(await hasExec('mq_app', 'public.seed_company_roles(uuid)'), false);
  assert.equal(await hasExec('mq_server', 'public.seed_company_roles(uuid)'), false);
  assert.equal(await hasExec('mq_app', 'public.compute_session_proof(uuid, text, timestamptz, integer)'), false);
});

// --- T19: TRUNCATE -------------------------------------------------------------------------------
test('M15-T19: TRUNCATE is denied to both application roles', async () => {
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`TRUNCATE projects`); }), '42501');
  await rejectsWith(serverTx(srv, s1.hash, async (c) => { await c.query(`TRUNCATE projects`); }), '42501');
});

// --- T20: atomicity ---------------------------------------------------------------------------------
test('M15-T20: a broken 0010 applies atomically (nothing left behind)', async () => {
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-m15-mig-bad-'));
  for (const f of fs.readdirSync(migDir)) fs.copyFileSync(path.join(migDir, f), path.join(badDir, f));
  fs.appendFileSync(path.join(badDir, '0010_m15_core.sql'), '\nTHIS IS NOT SQL;\n');
  let err: any = null;
  try { await migrate(atomicUrl, badDir); } catch (e) { err = e; }
  assert.ok(err, 'broken migration must fail');
  const ac = new pg.Client({ connectionString: atomicUrl }); await ac.connect();
  try {
    assert.equal((await ac.query(`select count(*)::int n from schema_migrations where name='0010_m15_core.sql'`)).rows[0].n, 0);
    assert.equal((await ac.query(`select count(*)::int n from pg_tables where schemaname='public' and tablename in ('bootstrap_claims','company_creation_requests','session_issuer_keys','allowed_transitions')`)).rows[0].n, 0);
    assert.equal((await ac.query(`select count(*)::int n from information_schema.columns where table_schema='public' and table_name='sessions' and column_name='proof'`)).rows[0].n, 0);
  } finally { await ac.end(); fs.rmSync(badDir, { recursive: true, force: true }); }
});

// --- T21: non-BYPASSRLS owner (setup-check shape) -----------------------------------------------------
test('M15-T21: migration works for a non-superuser owner without BYPASSRLS', async () => {
  assert.equal((await towner.query(`select rolbypassrls from pg_roles where rolname='towner'`)).rows[0].rolbypassrls, false);
  assert.equal((await towner.query(`select count(*)::int n from pg_tables where schemaname='public' and tablename='session_issuer_keys'`)).rows[0].n, 1);
  // v2: the automatic creator membership. PostgreSQL makes a non-superuser
  // CREATEROLE creator an ADMIN member of every role it creates, so on
  // this cluster (and on Neon, where neondb_owner creates the roles) the
  // owner IS a member of mq_server and mq_ops — ADMIN OPTION only, no
  // INHERIT, no SET. Anything else would be a poisoned state. (On the
  // superuser-owned main cluster there is no such row; see T02.)
  for (const role of ['mq_server', 'mq_ops']) {
    const rows = (await towner.query(`select pg_get_userbyid(member) m, admin_option, inherit_option, set_option from pg_auth_members where roleid=$1::regrole`, [role])).rows;
    assert.equal(rows.length, 1, role + ' must have exactly one member (the owner auto-membership)');
    assert.equal(rows[0].m, 'towner');
    assert.equal(rows[0].admin_option, true, role + ' owner auto-membership must be ADMIN');
    assert.equal(rows[0].inherit_option, false);
    assert.equal(rows[0].set_option, false);
  }
  // Setup-check-style probe as the owner: fake users/companies, then a
  // project insert under a real session hash, then a blocked cross-company one.
  await towner.query(`insert into users(id,phone,full_name,password_hash) values ('00000000-0000-0000-0000-0000000000a1','+000000000001','x','x'),('00000000-0000-0000-0000-0000000000a2','+000000000002','y','x')`);
  const c1 = (await towner.query(`insert into companies(id,name_ar,currency) values ('00000000-0000-0000-0000-0000000000c1','A','EGP') returning id`)).rows[0].id;
  const c2 = (await towner.query(`insert into companies(id,name_ar,currency) values ('00000000-0000-0000-0000-0000000000c2','B','EGP') returning id`)).rows[0].id;
  // The seed trigger worked for a non-BYPASSRLS owner (claim mechanism).
  // NOTE: the count must run as the cluster superuser: company_roles has
  // FORCE RLS, and towner (no session hash set) would see zero rows through
  // its own tenant policy — the same trap as the final projects count below.
  assert.equal((await root2m.query(`select count(*)::int n from company_roles where company_id=$1`, [c1])).rows[0].n, 10);
  assert.equal((await towner.query(`select count(*)::int n from bootstrap_claims`)).rows[0].n, 0);
  await towner.query(`insert into memberships(user_id, company_id, role) values('00000000-0000-0000-0000-0000000000a1',$1,'owner')`, [c1]);
  const sc = await mkSession(townerSrv, '00000000-0000-0000-0000-0000000000a1');
  await townerSrv.query(`SELECT public.set_session_company($1,$2)`, [sc.hash, c1]);
  await tenantTx(townerSrv, sc.hash, async (c) => { await c.query(`insert into projects(company_id, code, name, created_by) values($1,'P','a',$2)`, [c1, '00000000-0000-0000-0000-0000000000a1']); });
  await rejectsWith(tenantTx(townerSrv, sc.hash, async (c) => { await c.query(`insert into projects(company_id, code, name, created_by) values($1,'P','b',$2)`, [c2, '00000000-0000-0000-0000-0000000000a2']); }), '42501');
  assert.equal((await root2m.query(`select count(*)::int n from projects`)).rows[0].n, 1);
});

// --- T22: performance probe ---------------------------------------------------------------------------
test('M15-T22: tenant reads use the verified policy (plan recorded)', async () => {
  const plan = await tenantTx(srv, s1.hash, async (c) => (await c.query(`EXPLAIN (ANALYZE, BUFFERS) select * from projects order by code`)).rows.map((r: any) => r['QUERY PLAN']).join('\n'));
  assert.ok(plan.includes('projects'), 'plan must mention the table');
  // Informational only: with tiny test data a sequential scan is expected;
  // the measurement that matters (M-8) is on realistic volumes, recorded here.
  console.log('M15-T22 plan:\n' + plan);
});

// --- T23: policy inventory -------------------------------------------------------------------------------
test('M15-T23: policy inventory has no app.company_id and the right RLS flags', async () => {
  const pols = (await owner.query(`select policyname, tablename from pg_policies where schemaname='public' order by tablename, policyname`)).rows;
  assert.equal(pols.length, 22); // v4.1 (H1): + company_roles_bootstrap_select
  assert.equal(pols.filter((p: any) => p.policyname.endsWith('_tenant')).length, 17);
  const txt = (await owner.query(`select coalesce(qual,'') || ' ' || coalesce(with_check,'') as e from pg_policies where schemaname='public'`)).rows.map((r: any) => r.e).join('\n');
  assert.ok(!txt.includes('app.company_id'), 'no policy may reference app.company_id');
  assert.ok(txt.includes('verified_company_id'), 'tenant policies must use verified_company_id()');
  const flags = (await owner.query(`select relname, relrowsecurity rls, relforcerowsecurity force from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and relname in ('memberships','company_roles','role_permissions','audit_log') order by relname`)).rows;
  const byName = Object.fromEntries(flags.map((x: any) => [x.relname, x]));
  assert.deepEqual(byName.memberships, { relname: 'memberships', rls: true, force: false });
  assert.deepEqual(byName.company_roles, { relname: 'company_roles', rls: true, force: true });
  assert.deepEqual(byName.role_permissions, { relname: 'role_permissions', rls: true, force: true });
  assert.deepEqual(byName.audit_log, { relname: 'audit_log', rls: true, force: false });
  assert.equal((await owner.query(`select count(*)::int n from allowed_transitions`)).rows[0].n, 10);
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into allowed_transitions values('expense','approved','pending')`); }), '42501');
});

// --- T24: key rotation --------------------------------------------------------------------------------------
test('M15-T24: key rotation keeps old sessions valid during overlap', async () => {
  const s = await mkSession(srv, u1);
  await owner.query(`insert into session_issuer_keys(key_version, key_bytes) values(2, public.gen_random_bytes(32))`);
  // Old session (key 1) still verifies; new sessions use key 2.
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s.hash]);
    assert.equal((await c.query(`SELECT public.verified_user_id() u`)).rows[0].u, u1);
    await c.query('COMMIT');
  } finally { await c.end(); }
  const s2n = await mkSession(srv, u1);
  assert.equal((await owner.query(`select key_version from sessions where id=$1`, [s2n.id])).rows[0].key_version, 2);
  // Retire key 1: sessions issued under it still verify (the key row stays),
  // but no NEW session is issued under it.
  await owner.query(`update session_issuer_keys set retired_at = now() where key_version = 1`);
  const s3n = await mkSession(srv, u1);
  assert.equal((await owner.query(`select key_version from sessions where id=$1`, [s3n.id])).rows[0].key_version, 2);
});

// --- v2 helpers ---------------------------------------------------------------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Tracks whether a promise has settled yet, without awaiting it: used to
// prove that a concurrent operation BLOCKS (rather than failing fast).
function notSettled<T>(p: Promise<T>) {
  let done = false;
  const wrapped = p.then((v) => { done = true; return v; }, (e) => { done = true; throw e; });
  return { promise: wrapped, get done() { return done; } };
}

// --- T25: session pinning -------------------------------------------------------
// NOTE: company A holds three projects by now (A-1 from setup, A-9/A-10
// from T09), so a company-A listing is ['A-1', 'A-10', 'A-9'] (ORDER BY
// code is lexical). The pinning assertions are about WHICH company is
// visible, not about the row count: no B-1 may ever appear while in A.
test('M15-T25: session switch blocks behind a running tenant transaction and never switches it mid-flight', async () => {
  // Holder: a tenant transaction in A, kept open.
  const holder = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await holder.query(`SET LOCAL lock_timeout = '5s'`);
    assert.equal((await holder.query(`SELECT public.lock_active_membership() AS role`)).rows[0].role, 'owner');
    await holder.query('SET LOCAL ROLE mq_app');
    assert.deepEqual((await holder.query(`select code from projects order by code`)).rows.map((r: any) => r.code), ['A-1', 'A-10', 'A-9']);
    // Concurrent switch to B (u1 is project_manager in B): must BLOCK.
    const switcher = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await switcher.connect();
    try {
      await switcher.query(`SET lock_timeout = '5s'`);
      const attempt = notSettled(switcher.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]));
      await sleep(700);
      assert.equal(attempt.done, false, 'set_session_company must still be blocked while the tenant transaction is open');
      // The tenant transaction still sees company A only, mid-flight.
      assert.deepEqual((await holder.query(`select code from projects order by code`)).rows.map((r: any) => r.code), ['A-1', 'A-10', 'A-9']);
      assert.equal((await holder.query(`SELECT public.verified_company_id() co`)).rows[0].co, A);
      await holder.query('COMMIT');
      // After COMMIT the switch completes.
      await attempt.promise;
      assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B);
      // A fresh tenant transaction now sees B (project_manager), not A.
      assert.equal(await tenantTx(srv, s1.hash, async (_c, r) => r), 'project_manager');
      assert.deepEqual(await tenantTx(srv, s1.hash, async (c) => (await c.query(`select code from projects order by code`)).rows.map((r: any) => r.code)), ['B-1']);
    } finally { await switcher.end(); }
    // Switch back to A for the rest of the suite.
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
  } finally { await holder.end(); }
  // Boundary (v4, D-V4-01 — CHANGED from v3): a switch issued from
  // INSIDE the same transaction used to succeed by lock-upgrade semantics
  // (a transaction never blocks on a lock it already holds), so in v3 the
  // pin protected only against CONCURRENT transactions. The v4 guard
  // closes that hole: lock_active_membership() arms app.m15_locked_txn
  // and set_session_company() now refuses 42501 on the same connection
  // too. The 42501 must run under a SAVEPOINT (it aborts the txn).
  const self = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await self.connect();
  try {
    await self.query('BEGIN');
    await self.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await self.query(`SELECT public.lock_active_membership()`);
    await self.query('SAVEPOINT sp');
    await rejectsWith(self.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]), '42501');
    await self.query('ROLLBACK TO sp');
    assert.equal((await self.query(`SELECT public.verified_company_id() co`)).rows[0].co, A, 'the refused in-transaction switch left the company unchanged');
    await self.query('ROLLBACK');
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
  } finally { await self.end(); }
});

// --- T26: revoke during a transaction -------------------------------------------
test('M15-T26: revoking a session blocks behind a running tenant transaction, then takes effect', async () => {
  const holder = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await holder.query(`SET LOCAL lock_timeout = '5s'`);
    await holder.query(`SELECT public.lock_active_membership()`);
    await holder.query('SET LOCAL ROLE mq_app');
    assert.deepEqual((await holder.query(`select code from projects order by code`)).rows.map((r: any) => r.code), ['A-1', 'A-10', 'A-9']);
    const revoker = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await revoker.connect();
    try {
      await revoker.query(`SET lock_timeout = '5s'`);
      const attempt = notSettled(revoker.query(`SELECT public.revoke_session_by_hash($1)`, [s1.hash]));
      await sleep(700);
      assert.equal(attempt.done, false, 'revoke must still be blocked while the tenant transaction is open');
      assert.deepEqual((await holder.query(`select code from projects order by code`)).rows.map((r: any) => r.code), ['A-1', 'A-10', 'A-9']);
      await holder.query('COMMIT');
      await attempt.promise;
      // The session is now revoked: a fresh tenant transaction fails.
      await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`select 1`); }), '42501');
      assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows.length, 0);
    } finally { await revoker.end(); }
    // Restore the session for the rest of the suite (owner-only test
    // manipulation: clear the revocation; the proof is untouched).
    await owner.query(`update sessions set revoked_at=null where id=$1`, [s1.id]);
    assert.equal(await tenantTx(srv, s1.hash, async (_c, r) => r), 'owner');
  } finally { await holder.end(); }
});

// --- T27: one user, two companies, different roles -----------------------------
test('M15-T27: one user, two companies, different roles — correct role and data per company', async () => {
  assert.equal(await tenantTx(srv, s1.hash, async (_c, r) => r), 'owner');
  assert.deepEqual(await tenantTx(srv, s1.hash, async (c) => (await c.query(`select code from projects order by code`)).rows.map((r: any) => r.code)), ['A-1', 'A-10', 'A-9']);
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
  assert.equal(await tenantTx(srv, s1.hash, async (_c, r) => r), 'project_manager');
  assert.deepEqual(await tenantTx(srv, s1.hash, async (c) => (await c.query(`select code from projects order by code`)).rows.map((r: any) => r.code)), ['B-1']);
  // Cross-visibility: the B transaction cannot see A's project by id.
  const seen = await tenantTx(srv, s1.hash, async (c) => (await c.query(`select id from projects where id=$1`, [projA])).rows.length);
  assert.equal(seen, 0);
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  assert.equal(await tenantTx(srv, s1.hash, async (_c, r) => r), 'owner');
});

// --- T28: expiry mid-transaction + ROLLBACK releases the pin --------------------
test('M15-T28: session expiry mid-transaction fails closed; ROLLBACK releases the pin', async () => {
  // Short-lived session (2 seconds), switched to A.
  const shortToken = randToken(); const shortHash = sha(shortToken);
  const shortId = (await srv.query(`SELECT public.create_session($1, $2, now() + interval '2 seconds') AS id`, [shortHash, u1])).rows[0].id;
  await srv.query(`SELECT public.set_session_company($1,$2)`, [shortHash, A]);
  const holder = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(`SELECT set_config('app.session_token_hash', $1, true)`, [shortHash]);
    await holder.query(`SET LOCAL lock_timeout = '5s'`);
    await holder.query(`SELECT public.lock_active_membership()`);
    await holder.query('SET LOCAL ROLE mq_app');
    assert.deepEqual((await holder.query(`select code from projects order by code`)).rows.map((r: any) => r.code), ['A-1', 'A-10', 'A-9']);
    await sleep(2300); // the session expires while the transaction is open
    assert.equal((await holder.query(`SELECT public.verified_company_id() co`)).rows[0].co, null);
    assert.deepEqual((await holder.query(`select code from projects order by code`)).rows.map((r: any) => r.code), []);
    await holder.query('COMMIT');
  } finally { await holder.end(); }
  assert.equal((await owner.query(`select count(*)::int n from sessions where id=$1 and expires_at <= now()`, [shortId])).rows[0].n, 1);
  // ROLLBACK releases the pin: a blocked switch completes promptly after it.
  const holder2 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder2.connect();
  const sw = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await sw.connect();
  try {
    await holder2.query('BEGIN');
    await holder2.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await holder2.query(`SELECT public.lock_active_membership()`);
    await sw.query(`SET lock_timeout = '5s'`);
    const attempt = notSettled(sw.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]));
    await sleep(500);
    assert.equal(attempt.done, false, 'switch must be blocked while the holder transaction is open');
    await holder2.query('ROLLBACK');
    const t0 = Date.now();
    await attempt.promise;
    assert.ok(Date.now() - t0 < 2000, 'switch must complete promptly after ROLLBACK');
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B);
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  } finally { await holder2.end(); await sw.end(); }
});

// --- T29: full create_company on a NOBYPASSRLS owner ---------------------------
test('M15-T29: create_company works end-to-end on a NOBYPASSRLS owner', async () => {
  // v1 T21 never called create_company() here: it inserted companies
  // directly as the owner (roles only, no membership, no audit row). This
  // test exercises the full application path on the towner cluster.
  assert.equal((await towner.query(`select rolbypassrls from pg_roles where rolname='towner'`)).rows[0].rolbypassrls, false);
  const tu = (await towner.query(`insert into users(phone, full_name, password_hash) values('+200000000021','مستخدم اختبار','x') returning id`)).rows[0].id;
  const ts = await mkSession(townerSrv, tu);
  const res = await serverTx(townerSrv, ts.hash, async (c) => (await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة اختبار المالك', null, 'EGP', 'key-towner-1'])).rows[0]);
  assert.equal(res.duplicate, false);
  const C = res.company_id;
  // All artifacts, counted as the cluster superuser (the owner itself sees
  // 0 rows through its own tenant policy without a session hash).
  assert.equal((await root2m.query(`select count(*)::int n from company_roles where company_id=$1`, [C])).rows[0].n, 10);
  // v4.1 (H1): EXACTLY 83 on a NOBYPASSRLS owner — this is the H1
  // discriminator: the v4 migration seeds only 42 here (the seed
  // functions' EXISTS reads see no roles under FORCE RLS).
  assert.equal((await root2m.query(`select count(*)::int n from role_permissions where company_id=$1`, [C])).rows[0].n, 83);
  assert.equal((await root2m.query(`select role from memberships where user_id=$1 and company_id=$2`, [tu, C])).rows[0].role, 'owner');
  assert.equal((await root2m.query(`select count(*)::int n from audit_log where action='company.create' and company_id=$1 and actor_user_id=$2`, [C, tu])).rows[0].n, 1);
  assert.equal((await root2m.query(`select count(*)::int n from bootstrap_claims`)).rows[0].n, 0);
  // Same key + same payload -> duplicate:true, same company, no new rows.
  const dup = await serverTx(townerSrv, ts.hash, async (c) => (await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة اختبار المالك', null, 'EGP', 'key-towner-1'])).rows[0]);
  assert.equal(dup.company_id, C); assert.equal(dup.duplicate, true);
  // Same key + different payload -> 409 (23505).
  await rejectsWith(serverTx(townerSrv, ts.hash, async (c) => { await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة مختلفة', null, 'EGP', 'key-towner-1']); }), '23505');
  // The new company is usable: switch session, open a tenant transaction.
  await townerSrv.query(`SELECT public.set_session_company($1,$2)`, [ts.hash, C]);
  const p = await tenantTx(townerSrv, ts.hash, async (c) => (await c.query(`insert into projects(company_id, code, name, created_by) values($1,'T-1','مشروع اختبار',$2) returning id`, [C, tu])).rows[0].id);
  assert.ok(p);
});

// --- T30: mid-bootstrap failure rollback ----------------------------------------
test('M15-T30: a mid-bootstrap failure rolls everything back, nothing partial', async () => {
  // (a) create_company fails INSIDE the function, after the idempotency
  // row is reserved (NULL name_ar violates the companies NOT NULL
  // constraint): no request row, no company, no claim left behind.
  const before = (await owner.query(`select count(*)::int n from companies`)).rows[0].n;
  await rejectsWith(serverTx(srv, s1.hash, async (c) => { await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, [null, null, 'EGP', 'key-fail-1']); }), '23502');
  assert.equal((await owner.query(`select count(*)::int n from companies`)).rows[0].n, before);
  assert.equal((await owner.query(`select count(*)::int n from company_creation_requests where idempotency_key='key-fail-1'`)).rows[0].n, 0);
  assert.equal((await owner.query(`select count(*)::int n from bootstrap_claims`)).rows[0].n, 0);
  // (b) Explicit ROLLBACK after a fully successful create: nothing
  // persists — no company, roles, membership, audit row or request row.
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    const r = (await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['شركة ملغاة', null, 'EGP', 'key-fail-2'])).rows[0];
    const doomed = r.company_id;
    // The company row itself is visible in-transaction (companies has no
    // RLS and mq_server holds SELECT on it), which proves real rows were
    // created before the ROLLBACK. The seeded roles are NOT countable
    // here: company_roles has FORCE RLS and the session is pinned to A,
    // so the new company's roles are invisible to this transaction — and
    // no other transaction can see uncommitted rows at all. Seeding is
    // proved post-COMMIT in T29/T06 instead.
    assert.equal((await c.query(`select count(*)::int n from companies where id=$1`, [doomed])).rows[0].n, 1);
    await c.query('ROLLBACK');
    assert.equal((await owner.query(`select count(*)::int n from companies where id=$1`, [doomed])).rows[0].n, 0);
    assert.equal((await owner.query(`select count(*)::int n from company_roles where company_id=$1`, [doomed])).rows[0].n, 0);
    assert.equal((await owner.query(`select count(*)::int n from memberships where company_id=$1`, [doomed])).rows[0].n, 0);
    assert.equal((await owner.query(`select count(*)::int n from audit_log where company_id=$1`, [doomed])).rows[0].n, 0);
    assert.equal((await owner.query(`select count(*)::int n from company_creation_requests where idempotency_key='key-fail-2'`)).rows[0].n, 0);
    assert.equal((await owner.query(`select count(*)::int n from bootstrap_claims`)).rows[0].n, 0);
  } finally { await c.end(); }
});

// --- T31: mq_ops read is system-only (policy shape + behaviour) ----------------
test('M15-T31: audit_log_ops_select is system-only by policy shape and behaviour', async () => {
  const pol = (await owner.query(`select qual from pg_policies where schemaname='public' and tablename='audit_log' and policyname='audit_log_ops_select'`)).rows[0];
  assert.ok(pol, 'audit_log_ops_select must exist');
  assert.ok(pol.qual.includes('company_id IS NULL'), 'policy must require NULL company');
  assert.ok(pol.qual.includes('actor_user_id IS NULL'), 'policy must require NULL actor');
  assert.ok(pol.qual.includes('system.backup'), 'policy must use the named system list');
  // A row with an actor but no company is still invisible to mq_ops.
  const ops = new pg.Client({ connectionString: `postgres://mq_ops:mq-ops-pw@127.0.0.1:${port}/postgres` }); await ops.connect();
  try {
    await owner.query(`insert into audit_log(actor_user_id, action) values($1,'project.view')`, [u1]);
    assert.equal((await ops.query(`select count(*)::int n from audit_log where action='project.view'`)).rows[0].n, 0);
    assert.equal((await owner.query(`select count(*)::int n from audit_log where action='project.view'`)).rows[0].n, 1);
  } finally { await ops.end(); }
});

// --- T32: request_hash collisions ------------------------------------------------
test('M15-T32: request_hash is unambiguous (canonical JSONB, no | join)', async () => {
  const mk = async (nameAr: string | null, nameEn: string | null, key: string) =>
    serverTx(srv, s1.hash, async (c) => (await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, [nameAr, nameEn, 'EGP', key])).rows[0]);
  // The pair that collided under the v1 '|' join: ('a|b','c') vs ('a','b|c')
  // both produced the string 'a|b|c|EGP'.
  const r1 = await mk('a|b', 'c', 'key-col-1');
  assert.equal(r1.duplicate, false);
  const r2 = await mk('a', 'b|c', 'key-col-2');
  assert.equal(r2.duplicate, false, 'different payload must create a different company, not collide');
  assert.notEqual(r1.company_id, r2.company_id);
  // Same key + the colliding payload is a 409, not a false duplicate.
  await rejectsWith(serverTx(srv, s1.hash, async (c) => { await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['a', 'b|c', 'EGP', 'key-col-1']); }), '23505');
  // Arabic + separators.
  const r3 = await mk('شركة|أ', 'ب', 'key-col-3');
  assert.equal(r3.duplicate, false);
  const r4 = await mk('شركة', 'أ|ب', 'key-col-4');
  assert.equal(r4.duplicate, false);
  assert.notEqual(r3.company_id, r4.company_id);
  // Surrounding spaces are insignificant (normalised): a padded retry
  // returns the original result.
  const r5 = await mk('  شركة مسافات  ', 'x', 'key-col-5');
  assert.equal(r5.duplicate, false);
  const r5b = await mk('شركة مسافات', 'x', 'key-col-5');
  assert.equal(r5b.company_id, r5.company_id); assert.equal(r5b.duplicate, true);
  // Case is preserved: different case is a different payload.
  const r6 = await mk('Acme', null, 'key-col-6');
  assert.equal(r6.duplicate, false);
  await rejectsWith(serverTx(srv, s1.hash, async (c) => { await c.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, ['acme', null, 'EGP', 'key-col-6']); }), '23505');
  // Special characters: quotes, newline, backslash.
  const r7 = await mk('a"b\nc\\d', "e'f", 'key-col-7');
  assert.equal(r7.duplicate, false);
  const r7b = await mk('a"b\nc\\d', "e'f", 'key-col-7');
  assert.equal(r7b.duplicate, true); assert.equal(r7b.company_id, r7.company_id);
});

// --- T33: poisoned pre-migration state --------------------------------------------
test('M15-T33: poisoned pre-migration state fails the migration loudly and rolls back', async () => {
  const pRoot = new pg.Client({ connectionString: poisonUrl }); await pRoot.connect();
  try {
    await pRoot.query(`CREATE DATABASE m15poison OWNER postgres`);
    const pUrl = `postgres://postgres:pw@127.0.0.1:${port3}/m15poison`;
    const pDb = new pg.Client({ connectionString: pUrl }); await pDb.connect();
    try {
      // 0001-0009 only, via migDir9.
      assert.deepEqual(await migrate(pUrl, migDir9), ['0001_foundation.sql', '0002_sessions_projects.sql', '0003_files_chat.sql', '0004_roles_edit_delete.sql', '0005_contracts_boq_certificates.sql', '0006_expenses_custody.sql', '0007_no_self_approval_owed.sql', '0008_stock.sql', '0009_app_role_membership.sql']);
      // Poison 1: a pre-existing mq_server with SUPERUSER.
      await pRoot.query(`CREATE ROLE mq_server SUPERUSER LOGIN PASSWORD 'x'`);
      let err: any = null;
      try { await migrate(pUrl, migDir); } catch (e) { err = e; }
      assert.ok(err, 'migration must fail on a pre-existing SUPERUSER mq_server');
      assert.ok(String(err.message).includes('pre-flight'), `expected a pre-flight failure, got: ${err.message}`);
      assert.equal((await pDb.query(`select count(*)::int n from schema_migrations where name='0010_m15_core.sql'`)).rows[0].n, 0);
      assert.equal((await pDb.query(`select count(*)::int n from pg_tables where schemaname='public' and tablename='bootstrap_claims'`)).rows[0].n, 0);
      await pRoot.query(`DROP ROLE mq_server`);
      // Poison 2: an unexpected member of mq_app.
      await pRoot.query(`CREATE ROLE intruder LOGIN PASSWORD 'x'`);
      await pRoot.query(`GRANT mq_app TO intruder`);
      err = null;
      try { await migrate(pUrl, migDir); } catch (e) { err = e; }
      assert.ok(err, 'migration must fail on an unexpected mq_app member');
      assert.ok(String(err.message).includes('pre-flight'), `expected a pre-flight failure, got: ${err.message}`);
      assert.equal((await pDb.query(`select count(*)::int n from schema_migrations where name='0010_m15_core.sql'`)).rows[0].n, 0);
      await pRoot.query(`REVOKE mq_app FROM intruder`);
      await pRoot.query(`DROP ROLE intruder`);
      // Clean state now applies.
      assert.deepEqual(await migrate(pUrl, migDir), ['0010_m15_core.sql']);
      assert.equal((await pDb.query(`select count(*)::int n from schema_migrations`)).rows[0].n, 10);
    } finally { await pDb.end(); }
  } finally { await pRoot.end(); }
});

// --- T34: portability self-check ----------------------------------------------------
test('M15-T34: this test file is portable (no developer-machine paths)', async () => {
  const self = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  // (The literals are built by concatenation so this very test does not
  // itself contain the forbidden absolute path as a substring.)
  const homeSlash = '/home' + '/';
  const homeHatch = '/home' + '/hatch';
  assert.ok(!self.includes(homeHatch), 'test file must not contain a developer-machine home path');
  assert.ok(!self.includes(homeSlash), 'test file must not contain any absolute home path');
  assert.ok(self.includes('import.meta.url'), 'paths must resolve from the test file location');
  // The repo root resolved from this file exists and is a repo root.
  assert.ok(fs.existsSync(path.join(REPO, 'package.json')), 'REPO must resolve to the repo root');
  assert.ok(fs.existsSync(path.join(REPO, 'db', 'migrations', '0001_foundation.sql')));
  // The migration file actually exercised is the one from MQ_M15_MIGRATION
  // (or the repo default) — recorded with its hash at setup.
  assert.ok(fs.existsSync(MIGRATION_FILE));
  console.log(`M15-T34: REPO=${REPO} MIGRATION_FILE=${MIGRATION_FILE}`);
  // Temp dirs live under os.tmpdir(), never a hardcoded path.
  assert.ok(dir.startsWith(os.tmpdir()) && migDir.startsWith(os.tmpdir()));
});

// --- T35: backup/restore round-trip (v3: fixed restore, no manual DELETE) --------
test('M15-T35: backup/restore round-trip works on the migrated schema', async () => {
  // Restore target: empty DB with the same migrations.
  await owner.query(`CREATE DATABASE m15restore OWNER postgres`);
  assert.deepEqual(await migrate(restoreUrl, migDir), ['0001_foundation.sql', '0002_sessions_projects.sql', '0003_files_chat.sql', '0004_roles_edit_delete.sql', '0005_contracts_boq_certificates.sql', '0006_expenses_custody.sql', '0007_no_self_approval_owed.sql', '0008_stock.sql', '0009_app_role_membership.sql', '0010_m15_core.sql']);
  const manifest = await backup(mainUrl, backupDir);
  assert.deepEqual(manifest.migrations.map((m: any) => m.name), ['0001_foundation.sql', '0002_sessions_projects.sql', '0003_files_chat.sql', '0004_roles_edit_delete.sql', '0005_contracts_boq_certificates.sql', '0006_expenses_custody.sql', '0007_no_self_approval_owed.sql', '0008_stock.sql', '0009_app_role_membership.sql', '0010_m15_core.sql']);
  // v3 (format moqawel-backup-2): session_issuer_keys is EXCLUDED from the
  // backup — no file, no manifest entry, no digest — so the backup covers
  // every table EXCEPT the key table (25 of 26). The v2 expectation of 26
  // tables was the pre-fix behaviour and is deliberately not asserted.
  assert.equal(manifest.format, 'moqawel-backup-2');
  assert.ok(!Object.prototype.hasOwnProperty.call(manifest.tables, 'session_issuer_keys'), 'session_issuer_keys must never be backed up');
  assert.ok((manifest.excluded_tables || []).includes('session_issuer_keys'), 'the exclusion must be declared in the manifest');
  const tableCount = (await owner.query(`select count(*)::int n from pg_tables where schemaname='public' and tablename <> 'schema_migrations'`)).rows[0].n;
  assert.equal(Object.keys(manifest.tables).length, tableCount - 1, 'backup must cover every table except session_issuer_keys');
  assert.equal(manifest.tables.allowed_transitions.count, 10, 'allowed_transitions is backed up (10 seeded rows)');
  // v3 restore needs NO manual DELETE: allowed_transitions is a reference
  // table (deleted then re-inserted) and session_issuer_keys is rotated
  // inside the restore transaction. The v2 manual-DELETE workaround is gone.
  const res = await restore(restoreUrl, backupDir);
  assert.equal(res.tables, Object.keys(manifest.tables).length);
  assert.ok(res.rows > 0);
  const rc = new pg.Client({ connectionString: restoreUrl }); await rc.connect();
  try {
    for (const [t, exp] of Object.entries(manifest.tables) as any) {
      if (t === 'sessions') {
        // Sessions restore with key_version/proof stripped (the key material
        // is never backed up, and the source may reference a rotated key
        // the target never had — see the restore fix). The digest therefore
        // cannot match the manifest; instead compare the identity columns
        // of every session row, source vs restored, as JSON. revoked_at is
        // EXCLUDED from the comparison: restore deliberately revokes every
        // live session (asserted separately below), so it differs by design.
        const proj = `select id, token_hash, user_id, active_company_id, expires_at from sessions order by id`;
        assert.deepEqual(
          (await rc.query(proj)).rows.map((r: any) => JSON.stringify(r)),
          (await owner.query(proj)).rows.map((r: any) => JSON.stringify(r)),
          'sessions: identity columns must restore verbatim (proof columns excluded by design)');
        assert.equal((await rc.query(`select count(*)::int n from sessions where revoked_at is null`)).rows[0].n, 0, 'restore revokes every session');
        continue;
      }
      if (t === 'audit_log') {
        // Restore appends exactly one system.restore row AFTER its own
        // digest verification, so the restored audit_log is the manifest
        // rows + 1. Compare the digest over the manifest rows only.
        const arows = (await rc.query(`select to_jsonb(x)::text j from audit_log x where action <> 'system.restore'`)).rows.map((r: any) => sha(r.j)).sort();
        assert.equal(arows.length, exp.count, 'audit_log: row count mismatch after restore');
        assert.equal(sha(arows.join('')), exp.sha256, 'audit_log: content digest mismatch after restore');
        assert.equal((await rc.query(`select count(*)::int n from audit_log where action='system.restore'`)).rows[0].n, 1, 'exactly one system.restore row');
        continue;
      }
      const got = await tableDigest(rc, t);
      assert.equal(got.count, exp.count, `${t}: row count mismatch after restore`);
      assert.equal(got.sha256, exp.sha256, `${t}: content digest mismatch after restore`);
    }
    // Audit rows (including company.create) restored verbatim, plus the
    // one system.restore row the restore itself appends.
    const mainAudit = (await owner.query(`select count(*)::int n from audit_log`)).rows[0].n;
    const restoredAudit = (await rc.query(`select count(*)::int n from audit_log`)).rows[0].n;
    assert.equal(restoredAudit, mainAudit + 1, 'restored audit = source audit + system.restore');
    assert.ok((await rc.query(`select count(*)::int n from audit_log where action='company.create'`)).rows[0].n >= 2);
    console.log(`M15-T35: backup/restore verified for ${res.tables} tables, ${res.rows} rows (digests match)`);
  } finally { await rc.end(); }
});

// --- T36: restore rotates the issuer key; pre-restore sessions are dead ------
test('M15-T36: restore regenerates the issuer key; old sessions are dead, new sessions work', async () => {
  // s1 is a live session on the source with a valid proof (created in
  // test.before; its hash verifies through get_session_by_hash).
  assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [s1.hash])).rows.length, 1, 'source session verifies before backup');
  const srcKey = (await owner.query(`select encode(key_bytes,'hex') kb from session_issuer_keys order by key_version`)).rows.map((r: any) => r.kb).join(',');
  const restore2Url = `postgres://postgres:pw@127.0.0.1:${port}/m15restore2`;
  await owner.query(`CREATE DATABASE m15restore2 OWNER postgres`);
  assert.deepEqual(await migrate(restore2Url, migDir), ['0001_foundation.sql', '0002_sessions_projects.sql', '0003_files_chat.sql', '0004_roles_edit_delete.sql', '0005_contracts_boq_certificates.sql', '0006_expenses_custody.sql', '0007_no_self_approval_owed.sql', '0008_stock.sql', '0009_app_role_membership.sql', '0010_m15_core.sql']);
  await restore(restore2Url, backupDir); // the T35 backup; no manual step
  // Exactly one active key, and it is neither the source key nor the
  // target's own seeded key (rotation happened inside the restore txn).
  const rc = new pg.Client({ connectionString: restore2Url }); await rc.connect();
  try {
    const rkeys = (await rc.query(`select key_version, encode(key_bytes,'hex') kb from session_issuer_keys order by key_version`)).rows;
    assert.equal(rkeys.length, 1, 'exactly one key row after restore');
    assert.equal(rkeys[0].key_version, 1);
    assert.notEqual(rkeys[0].kb, srcKey, 'restored key is not the source key');
    assert.equal((await rc.query(`select count(*)::int n from sessions where revoked_at is null`)).rows[0].n, 0, 'no live session survives restore');
  } finally { await rc.end(); }
  // The old token hash verifies nowhere on the restored DB (mq_server),
  // and the proof check through verified_user_id() is NULL — even though
  // the session row is still there (revoked).
  const rs = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/m15restore2` }); await rs.connect();
  try {
    assert.equal((await rs.query(`select * from get_session_by_hash($1)`, [s1.hash])).rows.length, 0, 'old token hash: no row after restore');
    await rs.query('BEGIN'); await rs.query(`select set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    assert.equal((await rs.query(`select public.verified_user_id() u`)).rows[0].u, null, 'old proof does not verify after restore');
    await rs.query('COMMIT');
    // A new session created on the restored DB verifies with the fresh key.
    const h2 = sha(randToken());
    const nid = (await rs.query(`select public.create_session($1,$2,now()+interval '1 hour') as id`, [h2, u1])).rows[0].id;
    assert.ok(nid);
    assert.equal((await rs.query(`select * from get_session_by_hash($1)`, [h2])).rows.length, 1, 'new session verifies with the fresh key');
  } finally { await rs.end(); }
});

// --- T37: allowed_transitions restores exactly (the 10 seeded rows) ----------
test('M15-T37: allowed_transitions restores with exactly the 10 seeded transitions', async () => {
  // In ORDER BY (document_type, from_status, to_status) order:
  // contract < expense < payment_certificate; within each, alphabetical.
  const expected = [
    ['contract', 'active', 'closed'], ['contract', 'draft', 'active'], ['contract', 'draft', 'closed'],
    ['expense', 'pending', 'approved'], ['expense', 'pending', 'rejected'], ['expense', 'pending', 'voided'],
    ['payment_certificate', 'approved', 'paid'], ['payment_certificate', 'draft', 'submitted'],
    ['payment_certificate', 'submitted', 'approved'], ['payment_certificate', 'submitted', 'draft'],
  ];
  const rc = new pg.Client({ connectionString: restoreUrl }); await rc.connect();
  try {
    const rows = (await rc.query(`select document_type, from_status, to_status from allowed_transitions order by document_type, from_status, to_status`)).rows
      .map((r: any) => [r.document_type, r.from_status, r.to_status]);
    assert.deepEqual(rows, expected);
    const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
    const got = await tableDigest(rc, 'allowed_transitions');
    assert.equal(got.count, manifest.tables.allowed_transitions.count);
    assert.equal(got.sha256, manifest.tables.allowed_transitions.sha256, 'allowed_transitions digest matches the backup');
  } finally { await rc.end(); }
});

// --- T38: concurrent create_company, same idempotency key --------------------
test('M15-T38: concurrent create_company with the same key creates exactly one company', async () => {
  const srv2 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await srv2.connect();
  try {
    const key = 'race-key-' + randToken().slice(0, 12);
    const run = (c: pg.Client, name: string) => serverTx(c, s1.hash, async (x) => (await x.query(`SELECT * FROM public.create_company($1,$2,$3,$4)`, [name, null, 'EGP', key])).rows[0]);
    // Same key AND same payload (a true retry): a different payload with
    // the same key is a 23505 by design (see T32), not a duplicate.
    const [r1, r2] = await Promise.all([run(srv, 'شركة سباق'), run(srv2, 'شركة سباق')]);
    const dups = [r1.duplicate, r2.duplicate].sort();
    assert.deepEqual(dups, [false, true], 'exactly one creator, one duplicate');
    assert.equal(r1.company_id, r2.company_id, 'both calls return the same company');
    const n = (await owner.query(`select count(*)::int n from company_creation_requests where idempotency_key=$1`, [key])).rows[0].n;
    assert.equal(n, 1, 'exactly one creation request recorded');
    const cn = (await owner.query(`select count(*)::int n from companies where id=$1`, [r1.company_id])).rows[0].n;
    assert.equal(cn, 1, 'exactly one company row');
  } finally { await srv2.end(); }
});

// --- T39: concurrent revoke_other_sessions never deadlocks -------------------
test('M15-T39: concurrent revoke_other_sessions completes without deadlock; a revoke waits for an open tenant transaction', async () => {
  const srv2 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await srv2.connect();
  try {
    // (a) Two concurrent revocations of the same user's sessions.
    const sx = await mkSession(srv, u3); const sy = await mkSession(srv, u3); const sz = await mkSession(srv, u3);
    const outs = await Promise.allSettled([
      srv.query(`SELECT public.revoke_other_sessions($1)`, [sx.hash]),
      srv2.query(`SELECT public.revoke_other_sessions($1)`, [sx.hash]),
    ]);
    assert.ok(outs.every((o) => o.status === 'fulfilled'), 'both revocations complete: ' + JSON.stringify(outs.map((o: any) => o.reason?.message)));
    assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [sx.hash])).rows.length, 1, 'keeper survives');
    assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [sy.hash])).rows.length, 0, 'other session revoked');
    assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [sz.hash])).rows.length, 0, 'other session revoked');
    // (b) A revocation waits while a tenant transaction holds one of its
    // TARGET rows FOR SHARE, then applies once it commits. The keeper row
    // itself is never a target (revoke_other_sessions excludes the keeper
    // hash), so holding the keeper's transaction would NOT block it — the
    // held transaction must belong to one of the sessions being revoked.
    const other = await mkSession(srv, u1);
    await srv.query(`SELECT public.set_session_company($1,$2)`, [other.hash, A]);
    const held = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await held.connect();
    try {
      await held.query('BEGIN');
      await held.query(`SELECT set_config('app.session_token_hash', $1, true)`, [other.hash]);
      await held.query(`SET LOCAL lock_timeout='5s'`);
      await held.query(`SELECT public.lock_active_membership()`);
      await held.query('SET LOCAL ROLE mq_app');
      const revoking = srv2.query(`SELECT public.revoke_other_sessions($1)`, [s1.hash]);
      const settled = await Promise.race([revoking.then(() => 'done'), new Promise((r) => setTimeout(() => r('pending'), 500))]);
      assert.equal(settled, 'pending', 'the revocation waits while the tenant transaction holds a target row');
      await held.query('COMMIT');
      await revoking;
      assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [other.hash])).rows.length, 0, 'the other session is revoked once the transaction commits');
      assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [s1.hash])).rows.length, 1, 'the keeper survives');
    } finally { await held.end(); }
  } finally { await srv2.end(); }
});

// --- T40: in-transaction company switch — REFUSED by the v4 guard ---------
test('M15-T40: set_session_company inside a locked transaction is refused 42501 (v4 guard); after SET ROLE it is still 42501', async () => {
  // v3 recorded that a switch from inside the same transaction SUCCEEDED
  // by lock upgrade (the session row is already locked FOR SHARE by this
  // transaction, so set_session_company's UPDATE was a lock upgrade by
  // the same owner) and prevention was "server-side only". v4 closes
  // this at the DATABASE layer (D-V4-01): lock_active_membership() arms
  // a transaction-local flag (app.m15_locked_txn) and
  // set_session_company() refuses 42501 while it is set. Two halves:
  // (a) AFTER the lock, BEFORE SET LOCAL ROLE mq_app (still mq_server):
  //     the switch is now REFUSED 42501 — the lock upgrade no longer
  //     happens, because the function raises before touching the row.
  // (b) AFTER SET LOCAL ROLE mq_app (the tenantTx work section): the
  //     same call is refused 42501 as before — EXECUTE on
  //     set_session_company is granted to mq_server only, so the work
  //     section cannot switch at all.
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  await srv.query('BEGIN');
  try {
    await srv.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await srv.query(`SET LOCAL lock_timeout='5s'`);
    await srv.query(`SELECT public.lock_active_membership()`);
    assert.equal((await srv.query(`select public.verified_company_id() co`)).rows[0].co, A);
    // The expected 42501 aborts the transaction, so it must run under a
    // SAVEPOINT (rolled back right after) or no later statement in this
    // transaction could run at all ("current transaction is aborted").
    await srv.query('SAVEPOINT sp');
    await rejectsWith(srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]), '42501');
    await srv.query('ROLLBACK TO sp');
    assert.equal((await srv.query(`select public.verified_company_id() co`)).rows[0].co, A, 'the refused switch left the company unchanged');
    await srv.query('COMMIT');
  } catch (e) { try { await srv.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A, 'the refused switch did not persist');
  await tenantTx(srv, s1.hash, async (c) => {
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, A);
    await c.query('SAVEPOINT sp');
    await rejectsWith(c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]), '42501');
    await c.query('ROLLBACK TO sp');
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, A, 'the refused switch left the company unchanged');
  });
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
});

// --- T41: session_user guards on the new functions ---------------------------
test('M15-T41: get_session_by_hash and list_my_companies refuse mq_app and the owner', async () => {
  // As mq_server: both work. u1 is a member of A (owner) and B (manager).
  assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [s1.hash])).rows.length, 1);
  const mine = (await serverTx(srv, s1.hash, async (c) => (await c.query(`select * from public.list_my_companies()`)).rows));
  // u1 is a member of A and B — and of any company created for u1 by
  // earlier tests (T38's race company), so assert containment, not an
  // exact set. No company u1 is not a member of may appear: every row
  // must be one of u1's memberships (checked by company id below via the
  // memberships table, owner view).
  const memberIds = (await owner.query(`select company_id from memberships where user_id=$1`, [u1])).rows.map((r: any) => r.company_id).sort();
  assert.deepEqual(mine.map((r: any) => r.company_id).sort(), memberIds, 'mq_server lists all — and only — the user companies');
  assert.ok(mine.some((r: any) => r.company_id === A) && mine.some((r: any) => r.company_id === B), 'A and B are listed');
  assert.ok(mine.every((r: any) => r.status === 'active'));
  // As the owner: both refuse (session_user is postgres, not mq_server).
  await rejectsWith(owner.query(`select * from get_session_by_hash($1)`, [s1.hash]), '42501');
  await owner.query(`select set_config('app.session_token_hash', $1, true)`, [s1.hash]);
  try { await rejectsWith(owner.query(`select * from public.list_my_companies()`), '42501'); }
  finally { await owner.query(`select set_config('app.session_token_hash', '', false)`); }
  // As mq_app: both refuse. mq_app has NOLOGIN, so the check runs through
  // SET SESSION AUTHORIZATION from the superuser owner connection (no
  // persistent role change), and is reset in the finally.
  await owner.query(`select set_config('app.session_token_hash', $1, true)`, [s1.hash]);
  await owner.query(`SET SESSION AUTHORIZATION mq_app`);
  try {
    await rejectsWith(owner.query(`select * from get_session_by_hash($1)`, [s1.hash]), '42501');
    await rejectsWith(owner.query(`select * from public.list_my_companies()`), '42501');
  } finally { await owner.query(`RESET SESSION AUTHORIZATION`); await owner.query(`select set_config('app.session_token_hash', '', false)`); }
});

// --- T42: register_user / change_user_password -------------------------------
test('M15-T42: register_user and change_user_password work only as mq_server, only for the verified user', async () => {
  const phone = '+200000000099';
  const id = (await srv.query(`select public.register_user($1,$2,$3) as id`, [phone, 'اختبار', 'hash-v1'])).rows[0].id;
  assert.ok(id, 'register_user returns the new user id');
  assert.equal((await owner.query(`select phone from users where id=$1`, [id])).rows[0].phone, phone);
  // Same phone twice: the unique constraint refuses (23505).
  await rejectsWith(srv.query(`select public.register_user($1,$2,$3)`, [phone, 'مكرر', 'hash-v2']), '23505');
  // register_user as mq_app: refused by the session_user guard.
  await owner.query(`SET SESSION AUTHORIZATION mq_app`);
  try { await rejectsWith(owner.query(`select public.register_user($1,$2,$3)`, ['+200000000098', 'ممنوع', 'h']), '42501'); }
  finally { await owner.query(`RESET SESSION AUTHORIZATION`); }
  // Password change: the verified user can change their own password.
  const s = await mkSession(srv, id);
  await serverTx(srv, s.hash, async (c) => { await c.query(`select public.change_user_password($1,$2)`, [id, 'hash-v2']); });
  assert.equal((await owner.query(`select password_hash from users where id=$1`, [id])).rows[0].password_hash, 'hash-v2');
  // Another user's password: refused, even with a valid session of theirs.
  const sOther = await mkSession(srv, u2);
  await rejectsWith(serverTx(srv, sOther.hash, async (c) => { await c.query(`select public.change_user_password($1,$2)`, [id, 'hash-v3']); }), '42501');
  assert.equal((await owner.query(`select password_hash from users where id=$1`, [id])).rows[0].password_hash, 'hash-v2', 'the refused change left the hash untouched');
});

// --- T43: audit generic-plan regression (6+ inserts on one backend) ---------
test('M15-T43: audit inserts keep working past the 5th execution on one backend (no eager bootstrap_claims check)', async () => {
  // The v3 server integration found this defect: audit_insert_check's
  // company.create claim check was one AND expression, and once PL/pgSQL
  // switched to a generic plan (~5 executions per backend) the
  // bootstrap_claims EXISTS sublink was evaluated eagerly for EVERY audit
  // insert — but mq_app/mq_server hold no SELECT on bootstrap_claims, so
  // every later audit insert failed 42501 on a long-lived server. The fix
  // is nested IFs; this test executes 8 audit inserts on the SAME backend
  // (the single srv connection) and requires all 8 to succeed.
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  for (let i = 0; i < 8; i++) {
    await tenantTx(srv, s1.hash, async (c) => {
      await c.query(`insert into audit_log(company_id, actor_user_id, action, entity_id) values($1,$2,'test.t43',$3)`, [A, u1, '00000000-0000-0000-0000-0000000000' + (10 + i)]);
    });
  }
  const n = (await owner.query(`select count(*)::int n from audit_log where action='test.t43'`)).rows[0].n;
  assert.equal(n, 8, 'all 8 audit inserts (including the 6th, 7th, 8th) succeeded on one backend');
});

// --- T44: locked-transaction guard on the revoke paths + flag locality ------
test('M15-T44: revoke_* inside a locked transaction is refused 42501; the guard flag dies with the transaction', async () => {
  // (a) revoke_session_by_hash and revoke_other_sessions refuse inside a
  // locked transaction (the same v4 guard as T40's switch refusal).
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  const held = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await held.connect();
  try {
    await held.query('BEGIN');
    await held.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await held.query(`SET LOCAL lock_timeout='5s'`);
    await held.query(`SELECT public.lock_active_membership()`);
    await held.query('SAVEPOINT sp1');
    await rejectsWith(held.query(`SELECT public.revoke_session_by_hash($1)`, [s1.hash]), '42501');
    await held.query('ROLLBACK TO sp1');
    await held.query('SAVEPOINT sp2');
    await rejectsWith(held.query(`SELECT public.revoke_other_sessions($1)`, [s1.hash]), '42501');
    await held.query('ROLLBACK TO sp2');
    assert.equal((await held.query(`select public.verified_company_id() co`)).rows[0].co, A, 'the refused revocations left the session live and pinned');
    await held.query('COMMIT');
  } finally { await held.end(); }
  assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [s1.hash])).rows.length, 1, 'the session survives the refused revocations');
  // (b) The flag is transaction-local: after COMMIT the SAME session can
  // switch normally, and a fresh transaction that never locks can switch
  // too. (A switch from ANOTHER connection while a tenant transaction is
  // open still BLOCKS on the row lock — covered by the server-integration
  // concurrency test and by T39(b) for revocations.)
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B, 'switch works after the locked transaction ends');
  await srv.query('BEGIN');
  try {
    await srv.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
    assert.equal((await srv.query(`select public.verified_company_id() co`)).rows[0].co, A, 'switch works in a transaction that never locked');
    await srv.query('COMMIT');
  } catch (e) { try { await srv.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
});

// --- v4.1 (D-V4-01) / v4.2 (D-V4-01-R1): adversarial registry tests -----------
// The v4 GUC flag is dead in v4.1: the guard is the per-backend registry
// table pg_temp.m15_locked_txn AND a transaction-scoped advisory lock
// (class key 727273, re-derived from pg_locks), both armed by
// lock_active_membership(), read by m15_locked_txn_active(), enforced
// also by the sessions trigger).
// Convention (as in T40/T44): an expected 42501 runs under a SAVEPOINT
// rolled back immediately after, so later statements can still run.
const GUARD_MSG = 'session switch/revoke forbidden inside a locked transaction';
async function lockOn(c: pg.Client, hash: string) {
  await c.query('BEGIN');
  await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [hash]);
  await c.query(`SET LOCAL lock_timeout = '5s'`);
  await c.query(`SELECT public.lock_active_membership()`);
}
async function refusedSwitch(c: pg.Client, hash: string, company: string, msg = true) {
  await c.query('SAVEPOINT sp');
  const e = await rejectsWith(c.query(`SELECT public.set_session_company($1,$2)`, [hash, company]), '42501');
  if (msg) assert.ok(String(e.message).includes(GUARD_MSG), `expected the guard message, got: ${e.message}`);
  await c.query('ROLLBACK TO sp');
  return e;
}

// --- T45: forged/cleared GUC values inside a locked txn still refuse --------
test('M15-T45: clearing or forging app.m15_locked_txn inside a locked txn still refuses 42501 (GUC is dead)', async () => {
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  await srv.query('BEGIN');
  try {
    await srv.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await srv.query(`SET LOCAL lock_timeout='5s'`);
    await srv.query(`SELECT public.lock_active_membership()`);
    for (const v of ['', '0', 'false', '2', 'no']) {
      await srv.query('SAVEPOINT sp');
      await srv.query(`SELECT set_config('app.m15_locked_txn', $1, true)`, [v]);
      const e = await rejectsWith(srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]), '42501');
      assert.ok(String(e.message).includes(GUARD_MSG), `value ${JSON.stringify(v)}: expected the guard message, got: ${e.message}`);
      await srv.query('ROLLBACK TO sp');
    }
    // RESET and SET TO DEFAULT variants (session-level clearing).
    await srv.query('SAVEPOINT sp');
    await srv.query(`RESET app.m15_locked_txn`);
    const e1 = await rejectsWith(srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]), '42501');
    assert.ok(String(e1.message).includes(GUARD_MSG), `RESET: expected the guard message, got: ${e1.message}`);
    await srv.query('ROLLBACK TO sp');
    await srv.query('SAVEPOINT sp');
    await srv.query(`SET app.m15_locked_txn TO DEFAULT`);
    const e2 = await rejectsWith(srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]), '42501');
    assert.ok(String(e2.message).includes(GUARD_MSG), `SET TO DEFAULT: expected the guard message, got: ${e2.message}`);
    await srv.query('ROLLBACK TO sp');
    assert.equal((await srv.query(`select public.verified_company_id() co`)).rows[0].co, A, 'every refused switch left the company unchanged');
    await srv.query('COMMIT');
  } catch (e) { try { await srv.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A, 'the session is still in A');
});

// --- T46: forged GUC '1' in an UNLOCKED txn does not block -------------------
test('M15-T46: a forged app.m15_locked_txn = 1 in an unlocked txn does not block a switch (GUC is dead)', async () => {
  // This test FAILS on the v4 migration (the guard reads the GUC) and
  // passes on v4.1 — it is a discrimination check, not just a regression.
  await srv.query('BEGIN');
  try {
    await srv.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await srv.query(`SELECT set_config('app.m15_locked_txn', '1', true)`);
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await srv.query(`select public.verified_company_id() co`)).rows[0].co, B, 'the switch succeeds despite the forged flag');
    await srv.query('COMMIT');
  } catch (e) { try { await srv.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B);
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
});

// --- T47: session-level GUC poison does not leak to the next txn -------------
test('M15-T47: session-level GUC poison does not leak to the next txn on the same pooled backend', async () => {
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.m15_locked_txn', '1', false)`); // session-level, survives COMMIT
    await c.query('COMMIT');
    // The poison is still set at session level — but the guard never
    // reads it, so the switch in a fresh transaction succeeds.
    assert.equal((await c.query(`SELECT current_setting('app.m15_locked_txn', true) v`)).rows[0].v, '1', 'the poison is still set (setup check)');
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, B);
    await c.query('COMMIT');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
    await c.query(`RESET app.m15_locked_txn`);
  } finally { await c.end(); }
});

// --- T48: RESET ROLE after SET LOCAL ROLE cannot re-enable a switch ---------
test('M15-T48: RESET ROLE after SET LOCAL ROLE mq_app cannot re-enable a switch in a locked txn', async () => {
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  await srv.query('BEGIN');
  try {
    await srv.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await srv.query(`SET LOCAL lock_timeout='5s'`);
    await srv.query(`SELECT public.lock_active_membership()`);
    await srv.query('SET LOCAL ROLE mq_app');
    await srv.query(`SELECT set_config('app.m15_locked_txn', '', true)`); // no-op on v4.1; clears the v4 flag
    await srv.query('RESET ROLE');
    assert.equal((await srv.query(`SELECT current_user u`)).rows[0].u, 'mq_server', 'RESET ROLE restores mq_server');
    await refusedSwitch(srv, s1.hash, B); // 42501 WITH the guard message (registry, not grant)
    assert.equal((await srv.query(`select public.verified_company_id() co`)).rows[0].co, A);
    await srv.query('COMMIT');
  } catch (e) { try { await srv.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
});

// --- T49: SET LOCAL ROLE mq_app then switch refused (EXECUTE denial) ---------
test('M15-T49: SET LOCAL ROLE mq_app then switch is refused 42501 (EXECUTE denial; T40b regression pin)', async () => {
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  await srv.query('BEGIN');
  try {
    await srv.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await srv.query(`SELECT public.lock_active_membership()`);
    await srv.query('SET LOCAL ROLE mq_app');
    await srv.query('SAVEPOINT sp');
    await rejectsWith(srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]), '42501');
    await srv.query('ROLLBACK TO sp');
    assert.equal((await srv.query(`select public.verified_company_id() co`)).rows[0].co, A);
    await srv.query('COMMIT');
  } catch (e) { try { await srv.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
});

// --- T50: session-level SET ROLE then RESET ROLE, switch still refused ------
test('M15-T50: session-level SET ROLE mq_app then RESET ROLE then switch is refused 42501 with the guard message', async () => {
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  await srv.query('BEGIN');
  try {
    await srv.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await srv.query(`SELECT public.lock_active_membership()`);
    await srv.query('SET ROLE mq_app');
    await srv.query('RESET ROLE');
    assert.equal((await srv.query(`SELECT current_user u`)).rows[0].u, 'mq_server');
    await refusedSwitch(srv, s1.hash, B);
    assert.equal((await srv.query(`select public.verified_company_id() co`)).rows[0].co, A);
    await srv.query('COMMIT');
  } catch (e) { try { await srv.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
});

// --- T51: second-connection switch/revoke block then apply ------------------
test('M15-T51: a second-connection switch/revoke blocks behind a locked txn, then applies (COMMIT and ROLLBACK)', async () => {
  // Round 1 (COMMIT): switch s1 A -> B blocks, then applies.
  const holder = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder.connect();
  try {
    await lockOn(holder, s1.hash);
    await holder.query('SET LOCAL ROLE mq_app');
    const switcher = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await switcher.connect();
    try {
      await switcher.query(`SET lock_timeout = '5s'`);
      const attempt = notSettled(switcher.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]));
      await sleep(700);
      assert.equal(attempt.done, false, 'the second-connection switch must still be blocked while the txn is open');
      await holder.query('COMMIT');
      await attempt.promise;
      assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B);
    } finally { await switcher.end(); }
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  } finally { await holder.end(); }
  // Round 2 (ROLLBACK): revoke of a scratch session blocks, then applies promptly.
  const sx = await mkSession(srv, u1);
  await srv.query(`SELECT public.set_session_company($1,$2)`, [sx.hash, A]);
  const holder2 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder2.connect();
  const revoker = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await revoker.connect();
  try {
    await lockOn(holder2, sx.hash);
    await holder2.query('SET LOCAL ROLE mq_app');
    await revoker.query(`SET lock_timeout = '5s'`);
    const attempt = notSettled(revoker.query(`SELECT public.revoke_session_by_hash($1)`, [sx.hash]));
    await sleep(700);
    assert.equal(attempt.done, false, 'the second-connection revoke must still be blocked while the txn is open');
    await holder2.query('ROLLBACK');
    const t0 = Date.now();
    await attempt.promise;
    assert.ok(Date.now() - t0 < 2000, 'the revoke must complete promptly after ROLLBACK');
    assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [sx.hash])).rows.length, 0, 'the scratch session is revoked');
  } finally { await holder2.end(); await revoker.end(); }
});

// --- T52: switch works after COMMIT and after ROLLBACK, same backend --------
test('M15-T52: a switch works after COMMIT and after ROLLBACK on the same pooled backend', async () => {
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await lockOn(c, s1.hash);
    await c.query('COMMIT');
    await c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B, 'switch works after a locked COMMIT');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
    await lockOn(c, s1.hash);
    await c.query('ROLLBACK');
    await c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B, 'switch works after a locked ROLLBACK');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  } finally { await c.end(); }
});

// --- T53: registry does not leak across sequential txns ----------------------
test('M15-T53: the registry does not leak across sequential txns on one backend', async () => {
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await lockOn(c, s1.hash);
    await c.query('COMMIT');
    // Second locked txn on the same backend: the lock succeeds again
    // (fresh registry row) and the guarded call is refused again.
    await lockOn(c, s1.hash);
    await refusedSwitch(c, s1.hash, B);
    await c.query('COMMIT');
    await c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B, 'plain switch succeeds after the second COMMIT');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  } finally { await c.end(); }
});

// --- T54: squatted temp table fails closed at lock time ----------------------
test('M15-T54: a squatted temp registry table fails closed at lock time (42501 lock registry tampered)', async () => {
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    // Attacker-shaped: mq_server pre-creates the registry table itself
    // (same shape, pre-filled with a fake row for this xid).
    await c.query(`CREATE TEMP TABLE pg_temp.m15_locked_txn (xid xid8 NOT NULL PRIMARY KEY, session_hash text NOT NULL, locked_at timestamptz NOT NULL DEFAULT statement_timestamp()) ON COMMIT DELETE ROWS`);
    await c.query(`INSERT INTO pg_temp.m15_locked_txn(xid, session_hash) VALUES (pg_current_xact_id(), $1)`, [s1.hash]);
    const e = await rejectsWith(c.query(`SELECT public.lock_active_membership()`), '42501');
    assert.ok(String(e.message).includes('lock registry tampered'), `expected the tamper message, got: ${e.message}`);
    await c.query('ROLLBACK');
  } finally { await c.end(); }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A, 'the failed lock changed nothing');
});

// --- T55: direct registry DELETE/DROP/TRUNCATE inside a locked txn ----------
test('M15-T55: direct DELETE/DROP/TRUNCATE of the registry inside a locked txn each fail 42501', async () => {
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await lockOn(c, s1.hash);
    for (const q of [`DELETE FROM pg_temp.m15_locked_txn`, `DROP TABLE pg_temp.m15_locked_txn`, `TRUNCATE pg_temp.m15_locked_txn`]) {
      await c.query('SAVEPOINT sp');
      await rejectsWith(c.query(q), '42501');
      await c.query('ROLLBACK TO sp');
    }
    // The registry survived every attempt: the switch is still refused.
    await refusedSwitch(c, s1.hash, B);
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, A);
    await c.query('COMMIT');
  } finally { await c.end(); }
});

// --- T56: DISCARD TEMP / DISCARD ALL inside a locked txn --------------------
// REWRITTEN in v4.2 (D-V4-01-R1 root fix — the v4.1 expectation is
// SUPERSEDED): in v4.1 DISCARD TEMP succeeded, dropped the registry table,
// and the switch that followed SUCCEEDED (the residual). In v4.2 the guard
// no longer rests on the registry alone: lock_active_membership() also
// takes a transaction-scoped advisory lock (class key 727273), re-derived
// from pg_locks, which DISCARD TEMP cannot touch (probe P01c). So now:
// DISCARD TEMP still succeeds and still drops the registry table — but the
// switch afterwards is STILL refused 42501 with the guard message, and the
// company is still A. The registry being gone is asserted explicitly, so
// the test proves the ADVISORY layer (not the registry) is holding the
// lock. DISCARD ALL still fails 25001 as specified, and the lock survives.
// A future regression that drops the advisory layer fails loudly here
// (the switch would succeed, as in v4.1).
test('M15-T56: DISCARD TEMP drops the registry but the switch is STILL refused 42501 (advisory layer holds); DISCARD ALL fails 25001', async () => {
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    // Half 1 — DISCARD TEMP (v4.2: no longer a bypass):
    // it succeeds and the registry table is gone — but the switch is
    // still refused, because the advisory lock survives it.
    await lockOn(c, s1.hash);
    await c.query('DISCARD TEMP');
    assert.equal((await c.query(`select to_regclass('pg_temp.m15_locked_txn') r`)).rows[0].r, null, 'DISCARD TEMP dropped the registry table');
    await refusedSwitch(c, s1.hash, B);
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, A, 'after DISCARD TEMP the switch is still refused (advisory layer)');
    // The revoke paths are refused too, with the registry gone.
    await c.query('SAVEPOINT sp');
    const er = await rejectsWith(c.query(`SELECT public.revoke_session_by_hash($1)`, [s1.hash]), '42501');
    assert.ok(String(er.message).includes(GUARD_MSG), `revoke: expected the guard message, got: ${er.message}`);
    await c.query('ROLLBACK TO sp');
    await c.query('COMMIT');
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A, 'the refused switch changed nothing');
    // Half 2 — DISCARD ALL (as specified): 25001, and the lock survives.
    await lockOn(c, s1.hash);
    await c.query('SAVEPOINT sp');
    const e = await rejectsWith(c.query('DISCARD ALL'), '25001');
    assert.ok(String(e.message).includes('cannot run inside a transaction block'), `expected the txn-block message, got: ${e.message}`);
    await c.query('ROLLBACK TO sp');
    await refusedSwitch(c, s1.hash, B);
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, A);
    await c.query('COMMIT');
  } finally { await c.end(); }
});

// --- T57: savepoint sandwich -------------------------------------------------
test('M15-T57: ROLLBACK TO a pre-lock savepoint undoes the locked work AND the lock (PG semantics, not a hole)', async () => {
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query('SAVEPOINT pre');
    await c.query(`SELECT public.lock_active_membership()`);
    await c.query('SET LOCAL ROLE mq_app');
    await c.query(`insert into projects(company_id, code, name, created_by) values($1,'T57-MARKER','marker',$2)`, [A, u1]);
    await c.query('ROLLBACK TO pre');
    // BOTH are true: the marker row is gone (the work was undone) AND
    // the transaction is no longer locked (the registry row went with
    // it) — so no sequence keeps locked work while shedding the lock.
    assert.equal((await owner.query(`select count(*)::int n from projects where code='T57-MARKER'`)).rows[0].n, 0, 'the marker row is gone');
    await c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, B, 'the switch is allowed once the txn is no longer locked');
    // Re-lock in the same transaction: the guard is back immediately.
    await c.query(`SELECT public.lock_active_membership()`);
    await refusedSwitch(c, s1.hash, A);
    await c.query('ROLLBACK'); // the B switch inside this txn is undone too
  } finally { await c.end(); }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A, 'the rolled-back switch did not persist');
});

// --- T58: double lock in one txn is idempotent -------------------------------
test('M15-T58: locking twice in one transaction is idempotent (no PK error); the switch is still refused', async () => {
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await lockOn(c, s1.hash);
    const role2 = (await c.query(`SELECT public.lock_active_membership() AS role`)).rows[0].role;
    assert.equal(role2, 'owner', 'the second lock returns the same role');
    await refusedSwitch(c, s1.hash, B);
    await c.query('COMMIT');
  } finally { await c.end(); }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
});

// --- T59: trigger blocks a sessions UPDATE bypassing the helper -------------
test('M15-T59: the sessions trigger blocks a direct UPDATE bypassing the helper functions', async () => {
  // Test-only probe: a DEFINER function that UPDATEs sessions with NO
  // helper check (the bypass the trigger exists to stop). Dropped in cleanup.
  await owner.query(`CREATE OR REPLACE FUNCTION public.m15_test_probe_switch(p_hash text, p_company uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN UPDATE public.sessions SET active_company_id = p_company WHERE token_hash = p_hash; END $$`);
  await owner.query(`GRANT EXECUTE ON FUNCTION public.m15_test_probe_switch(text, uuid) TO mq_server`);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await lockOn(c, s1.hash);
    await c.query('SAVEPOINT sp');
    const e = await rejectsWith(c.query(`SELECT public.m15_test_probe_switch($1,$2)`, [s1.hash, B]), '42501');
    assert.ok(String(e.message).includes(GUARD_MSG), `expected the guard message from the trigger, got: ${e.message}`);
    await c.query('ROLLBACK TO sp');
    // Direct UPDATE as mq_server inside the locked txn: 42501 (no grant).
    await c.query('SAVEPOINT sp2');
    await rejectsWith(c.query(`UPDATE sessions SET active_company_id=$1 WHERE token_hash=$2`, [B, s1.hash]), '42501');
    await c.query('ROLLBACK TO sp2');
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, A, 'the row is unchanged');
    await c.query('COMMIT');
    // Outside a locked txn the probe succeeds (the trigger only guards
    // locked transactions) — then switch back for the rest of the suite.
    await c.query(`SELECT public.m15_test_probe_switch($1,$2)`, [s1.hash, B]);
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B, 'the probe works outside a locked txn');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  } finally {
    await c.end();
    await owner.query(`DROP FUNCTION IF EXISTS public.m15_test_probe_switch(text, uuid)`);
  }
});

// --- T60: helper not executable by app roles ---------------------------------
test('M15-T60: m15_locked_txn_active() is not executable by mq_server or mq_app; the owner reads false outside a lock', async () => {
  await rejectsWith(srv.query(`SELECT public.m15_locked_txn_active()`), '42501');
  await owner.query(`SET SESSION AUTHORIZATION mq_app`);
  try { await rejectsWith(owner.query(`SELECT public.m15_locked_txn_active()`), '42501'); }
  finally { await owner.query(`RESET SESSION AUTHORIZATION`); }
  assert.equal((await owner.query(`SELECT public.m15_locked_txn_active() v`)).rows[0].v, false, 'outside a locked txn the helper returns false');
});

// --- T61: registry owned by the migration owner, unreadable by mq_server ----
test('M15-T61: the registry table is owned by the migration owner and unreadable by mq_server', async () => {
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await lockOn(c, s1.hash);
    assert.equal((await c.query(`SELECT pg_get_userbyid(relowner) o FROM pg_class WHERE oid='pg_temp.m15_locked_txn'::regclass`)).rows[0].o, 'postgres', 'the registry is owned by the migration owner, not mq_server');
    await c.query('SAVEPOINT sp');
    await rejectsWith(c.query(`SELECT * FROM pg_temp.m15_locked_txn`), '42501');
    await c.query('ROLLBACK TO sp');
    await c.query('COMMIT');
  } finally { await c.end(); }
});

// --- T62: lock_timeout still yields 55P03 ------------------------------------
test('M15-T62: lock_timeout still yields 55P03 for a membership UPDATE and for a switch attempt', async () => {
  const holder = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder.connect();
  const other = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await other.connect();
  try {
    await lockOn(holder, s1.hash);
    await holder.query('SET LOCAL ROLE mq_app');
    await other.query('BEGIN');
    await other.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await other.query(`SET LOCAL lock_timeout='300ms'`);
    let t0 = Date.now();
    await rejectsWith(other.query(`update memberships set status='suspended' where user_id=$1 and company_id=$2`, [u1, A]), '55P03');
    assert.ok(Date.now() - t0 >= 250, 'the membership UPDATE must have waited ~300ms');
    await other.query('ROLLBACK');
    await other.query('BEGIN');
    await other.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await other.query(`SET LOCAL lock_timeout='300ms'`);
    t0 = Date.now();
    await rejectsWith(other.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]), '55P03');
    assert.ok(Date.now() - t0 >= 250, 'the switch attempt must still have been blocked at 300ms+');
    await other.query('ROLLBACK');
    await holder.query('COMMIT');
  } finally { await holder.end(); await other.end(); }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
});

// --- T63: ordinary (unlocked) transactions unaffected ------------------------
test('M15-T63: ordinary transactions are unaffected — change-password + revoke_other_sessions succeed without a lock', async () => {
  const sx = await mkSession(srv, u1);
  await serverTx(srv, s1.hash, async (c) => {
    await c.query(`select public.change_user_password($1,$2)`, [u1, 'hash-t63']);
    await c.query(`SELECT public.revoke_other_sessions($1)`, [s1.hash]);
  });
  assert.equal((await owner.query(`select password_hash from users where id=$1`, [u1])).rows[0].password_hash, 'hash-t63', 'the password change applied');
  assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [sx.hash])).rows.length, 0, 'the other session was revoked');
  assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [s1.hash])).rows.length, 1, 'the current session is live');
});

// --- T64: lock works after a rollback dropped the temp table -----------------
test('M15-T64: locking works after a rollback dropped the temp table (no plan-cache staleness)', async () => {
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(`CREATE TEMP TABLE pg_temp.m15_locked_txn (xid xid8 NOT NULL PRIMARY KEY, session_hash text NOT NULL, locked_at timestamptz NOT NULL DEFAULT statement_timestamp()) ON COMMIT DELETE ROWS`);
    await c.query('ROLLBACK'); // the table creation is rolled back with the txn
    await lockOn(c, s1.hash);
    await refusedSwitch(c, s1.hash, B);
    await c.query('COMMIT');
  } finally { await c.end(); }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
});

// --- T65: no function definition references the v4 GUC -----------------------
test('M15-T65: no function definition references app.m15_locked_txn (Section L passes at apply)', async () => {
  // NOTE: pg_get_functiondef() raises on aggregates, and the planner may
  // evaluate it before a namespace filter (the v4 discrimination run
  // failed here with "array_agg is an aggregate function"), so ordinary
  // functions are selected in a subquery first (prokind = 'f').
  const n = (await owner.query(`select count(*)::int n from (select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f') f where pg_get_functiondef(f.oid) like '%app.m15_locked_txn%'`)).rows[0].n;
  assert.equal(n, 0, 'the v4 GUC must appear in no function definition');
});

// --- T66: concurrent locked txns on different sessions do not block ---------
test('M15-T66: concurrent locked transactions on different sessions do not block each other', async () => {
  const h1 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await h1.connect();
  const h2 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await h2.connect();
  try {
    await lockOn(h1, s1.hash);
    await h1.query('SET LOCAL ROLE mq_app');
    await lockOn(h2, s2.hash);
    await h2.query('SET LOCAL ROLE mq_app');
    // Both holders are locked at the same time; both read their own
    // company's data without waiting on each other.
    assert.deepEqual((await h1.query(`select code from projects order by code`)).rows.map((r: any) => r.code), ['A-1', 'A-10', 'A-9']);
    assert.deepEqual((await h2.query(`select code from projects order by code`)).rows.map((r: any) => r.code), ['B-1']);
    await h1.query('COMMIT');
    await h2.query('COMMIT');
  } finally { await h1.end(); await h2.end(); }
});

// --- T67: T28 preserved (expiry fail-closed; ROLLBACK releases the pin) -----
test('M15-T67: short-lived session, lock, sleep past expiry — verified_company_id() NULL fail-closed; ROLLBACK releases the pin', async () => {
  const shortToken = randToken(); const shortHash = sha(shortToken);
  const shortId = (await srv.query(`SELECT public.create_session($1, $2, now() + interval '2 seconds') AS id`, [shortHash, u1])).rows[0].id;
  await srv.query(`SELECT public.set_session_company($1,$2)`, [shortHash, A]);
  const holder = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(`SELECT set_config('app.session_token_hash', $1, true)`, [shortHash]);
    await holder.query(`SET LOCAL lock_timeout = '5s'`);
    await holder.query(`SELECT public.lock_active_membership()`);
    await holder.query('SET LOCAL ROLE mq_app');
    assert.deepEqual((await holder.query(`select code from projects order by code`)).rows.map((r: any) => r.code), ['A-1', 'A-10', 'A-9']);
    await sleep(2300);
    assert.equal((await holder.query(`SELECT public.verified_company_id() co`)).rows[0].co, null);
    assert.deepEqual((await holder.query(`select code from projects order by code`)).rows.map((r: any) => r.code), []);
    await holder.query('COMMIT');
  } finally { await holder.end(); }
  assert.equal((await owner.query(`select count(*)::int n from sessions where id=$1 and expires_at <= now()`, [shortId])).rows[0].n, 1);
  const holder2 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder2.connect();
  const sw = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await sw.connect();
  try {
    await holder2.query('BEGIN');
    await holder2.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await holder2.query(`SELECT public.lock_active_membership()`);
    await sw.query(`SET lock_timeout = '5s'`);
    const attempt = notSettled(sw.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]));
    await sleep(500);
    assert.equal(attempt.done, false, 'switch must be blocked while the holder transaction is open');
    await holder2.query('ROLLBACK');
    const t0 = Date.now();
    await attempt.promise;
    assert.ok(Date.now() - t0 < 2000, 'switch must complete promptly after ROLLBACK');
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B);
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  } finally { await holder2.end(); await sw.end(); }
});

// --- v4.1 review findings ----------------------------------------------------

// --- T68 (M1): guard after SET LOCAL ROLE, with a temporary grant -----------
test('M15-T68: a guarded function refuses after SET LOCAL ROLE mq_app even WITH a temporary EXECUTE grant (the guard, not the grant)', async () => {
  // Grant EXECUTE temporarily (owner), so a refusal can only come from
  // the guard itself — without the grant the same 42501 would prove
  // nothing about the guard. Revoked again in cleanup.
  await owner.query(`GRANT EXECUTE ON FUNCTION public.get_session_by_hash(text) TO mq_app`);
  await owner.query(`GRANT EXECUTE ON FUNCTION public.lock_active_membership() TO mq_app`);
  try {
    await srv.query('BEGIN');
    try {
      await srv.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
      await srv.query('SET LOCAL ROLE mq_app');
      await srv.query('SAVEPOINT sp');
      const e = await rejectsWith(srv.query(`select * from get_session_by_hash($1)`, [s1.hash]), '42501');
      assert.ok(String(e.message).includes('only callable as mq_server'), `expected the guard message, got: ${e.message}`);
      await srv.query('ROLLBACK TO sp');
      await srv.query('COMMIT');
    } catch (e) { try { await srv.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
    await srv.query('BEGIN');
    try {
      await srv.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
      await srv.query('SET LOCAL ROLE mq_app');
      await srv.query('SAVEPOINT sp');
      const e = await rejectsWith(srv.query(`SELECT public.lock_active_membership()`), '42501');
      assert.ok(String(e.message).includes('only callable as mq_server'), `expected the guard message, got: ${e.message}`);
      await srv.query('ROLLBACK TO sp');
      await srv.query('ROLLBACK');
    } catch (e) { try { await srv.query('ROLLBACK'); } catch { /* already gone */ } throw e; }
  } finally {
    await owner.query(`REVOKE EXECUTE ON FUNCTION public.get_session_by_hash(text) FROM mq_app`);
    await owner.query(`REVOKE EXECUTE ON FUNCTION public.lock_active_membership() FROM mq_app`);
  }
  // The grants are gone again: the guard matrix is unchanged.
  assert.equal((await owner.query(`select has_function_privilege('mq_app', 'public.get_session_by_hash(text)', 'EXECUTE') h`)).rows[0].h, false);
  assert.equal((await owner.query(`select has_function_privilege('mq_app', 'public.lock_active_membership()', 'EXECUTE') h`)).rows[0].h, false);
});

// --- T69 (M3): submitted-certificate totals are frozen -----------------------
test('M15-T69: a submitted certificate totals edit is refused 23514; reject/approve out of submitted still work', async () => {
  const cc = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into payment_certificates(company_id, contract_id, seq, period_end, created_by) values($1,$2,30,'2026-12-31',$3) returning id`, [A, contractA, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='submitted', gross=1000, total=1000 where id=$1`, [cc]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set gross=2000 where id=$1`, [cc]); }), '23514');
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set total=500 where id=$1`, [cc]); }), '23514');
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set retention=100 where id=$1`, [cc]); }), '23514');
  // Status transitions out of submitted are unaffected: approve works.
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='approved', approved_by=$2 where id=$1`, [cc, u2]); });
  assert.equal((await owner.query(`select status from payment_certificates where id=$1`, [cc])).rows[0].status, 'approved');
  // Reject path on a second certificate: submitted -> draft still works
  // and clears the totals (the earlier branch, not the frozen branch).
  const cc2 = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into payment_certificates(company_id, contract_id, seq, period_end, created_by) values($1,$2,31,'2026-12-31',$3) returning id`, [A, contractA, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='submitted', gross=700, total=700 where id=$1`, [cc2]); });
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='draft', gross=null, total=null where id=$1`, [cc2]); });
  const r2 = (await owner.query(`select status, gross, total from payment_certificates where id=$1`, [cc2])).rows[0];
  assert.equal(r2.status, 'draft'); assert.equal(r2.gross, null); assert.equal(r2.total, null);
});

// --- T70 (M4a): advisory lock serialises login vs revoke --------------------
test('M15-T70: a login racing revoke_other_sessions waits on the per-user advisory lock and is then revoked', async () => {
  const keeper = await mkSession(srv, u3);
  const newHash = sha(randToken());
  const creator = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await creator.connect();
  const revoker = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await revoker.connect();
  try {
    await creator.query('BEGIN');
    // create_session inside an explicit txn holds the advisory xact lock
    // for u3 until COMMIT — a concurrent revoke for u3 must wait on it.
    await creator.query(`SELECT public.create_session($1, $2, now() + interval '12 hours')`, [newHash, u3]);
    const attempt = notSettled(revoker.query(`SELECT public.revoke_other_sessions($1)`, [keeper.hash]));
    await sleep(500);
    assert.equal(attempt.done, false, 'the revocation must wait while the login transaction holds the advisory lock');
    await creator.query('COMMIT');
    await attempt.promise;
    assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [newHash])).rows.length, 0, 'the racing login was revoked with the rest');
    assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [keeper.hash])).rows.length, 1, 'the keeper survives');
  } finally { await creator.end(); await revoker.end(); }
});

// --- T71 (M4b): revoked/expired/tampered keeper cannot authorise revoke ----
test('M15-T71: revoke_other_sessions with a revoked, expired or proof-tampered keeper revokes nothing', async () => {
  const other = await mkSession(srv, u3);
  // Revoked keeper.
  const k1 = await mkSession(srv, u3);
  await srv.query(`SELECT public.revoke_session_by_hash($1)`, [k1.hash]);
  await srv.query(`SELECT public.revoke_other_sessions($1)`, [k1.hash]);
  assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [other.hash])).rows.length, 1, 'the other session survives a revoked keeper');
  // Expired keeper.
  const k2hash = sha(randToken());
  await srv.query(`SELECT public.create_session($1, $2, now() - interval '1 hour')`, [k2hash, u3]);
  await srv.query(`SELECT public.revoke_other_sessions($1)`, [k2hash]);
  assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [other.hash])).rows.length, 1, 'the other session survives an expired keeper');
  // Proof-tampered keeper.
  const k3 = await mkSession(srv, u3);
  await owner.query(`update sessions set proof = '\\x00' where id=$1`, [k3.id]);
  await srv.query(`SELECT public.revoke_other_sessions($1)`, [k3.hash]);
  assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [other.hash])).rows.length, 1, 'the other session survives a proof-tampered keeper');
});

// --- T72 (M6): closed-custody triggers ---------------------------------------
test('M15-T72: the closed-custody invariant is enforced by the database', async () => {
  const k = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into custodies(company_id, holder_user_id, name, created_by) values($1,$2,'عهدة T72',$3) returning id`, [A, u1, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into custody_entries(company_id, custody_id, kind, amount, created_by) values($1,$2,'issue',1000,$3)`, [A, k, u1]); });
  const e = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into expenses(company_id, custody_id, expense_date, amount, category, description, created_by) values($1,$2,'2026-11-01',1000,'materials','مصروف عهدة',$3) returning id`, [A, k, u1])).rows[0].id);
  // Balance is zero (1000 issued - 1000 pending): close succeeds.
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update custodies set status='closed' where id=$1`, [k]); });
  assert.equal((await owner.query(`select status from custodies where id=$1`, [k])).rows[0].status, 'closed');
  // No entry of any kind into a closed custody.
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into custody_entries(company_id, custody_id, kind, amount, created_by) values($1,$2,'issue',5,$3)`, [A, k, u1]); }), '23514');
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into custody_entries(company_id, custody_id, kind, amount, created_by) values($1,$2,'return',5,$3)`, [A, k, u1]); }), '23514');
  // No status change on its expense — except approve (balance-neutral).
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='rejected', reject_reason='x' where id=$1`, [e]); }), '23514');
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='voided', void_reason='x' where id=$1`, [e]); }), '23514');
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='approved', approved_by=$2, approved_at=now() where id=$1`, [e, u2]); });
  assert.equal((await owner.query(`select status from expenses where id=$1`, [e])).rows[0].status, 'approved');
  // Closed is terminal: reopening is refused.
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update custodies set status='open' where id=$1`, [k]); }), '23514');
  // Close with a non-zero balance is refused.
  const k2 = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into custodies(company_id, holder_user_id, name, created_by) values($1,$2,'عهدة T72b',$3) returning id`, [A, u1, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into custody_entries(company_id, custody_id, kind, amount, created_by) values($1,$2,'issue',500,$3)`, [A, k2, u1]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update custodies set status='closed' where id=$1`, [k2]); }), '23514');
  // Close with zero balance but non-zero owed is refused.
  const k3 = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into custodies(company_id, holder_user_id, name, created_by) values($1,$2,'عهدة T72c',$3) returning id`, [A, u1, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into custody_entries(company_id, custody_id, kind, amount, created_by) values($1,$2,'issue',500,$3)`, [A, k3, u1]); });
  const e3 = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into expenses(company_id, custody_id, expense_date, amount, category, description, created_by, paid_by_holder) values($1,$2,'2026-11-01',100,'materials','من جيبي',$3,true) returning id`, [A, k3, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update expenses set status='approved', approved_by=$2, approved_at=now() where id=$1`, [e3, u2]); });
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into custody_entries(company_id, custody_id, kind, amount, created_by) values($1,$2,'return',500,$3)`, [A, k3, u1]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update custodies set status='closed' where id=$1`, [k3]); }), '23514');
  // Owner path is exempt (restore): an owner entry into a closed custody works.
  await owner.query(`insert into custody_entries(company_id, custody_id, kind, amount, created_by) values($1,$2,'return',1,$3)`, [A, k, u1]);
  assert.equal((await owner.query(`select count(*)::int n from custody_entries where custody_id=$1`, [k])).rows[0].n, 2);
});

// --- T73 (L2): Section L additions, asserted as tests ------------------------
test('M15-T73: allowed_transitions exact set, FORCE on all 13 tenant tables, trigger-function EXECUTE, mq_server no DELETE, sessions RLS', async () => {
  const got = (await owner.query(`select document_type || '>' || from_status || '>' || to_status t from allowed_transitions order by document_type, from_status, to_status`)).rows.map((r: any) => r.t).join(',');
  assert.equal(got, 'contract>active>closed,contract>draft>active,contract>draft>closed,expense>pending>approved,expense>pending>rejected,expense>pending>voided,payment_certificate>approved>paid,payment_certificate>draft>submitted,payment_certificate>submitted>approved,payment_certificate>submitted>draft');
  const forced = (await owner.query(`select count(*)::int n from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('projects','files','chat_messages','contracts','boq_items','payment_certificates','certificate_lines','custodies','custody_entries','expenses','warehouses','stock_items','stock_movements') and c.relrowsecurity and c.relforcerowsecurity`)).rows[0].n;
  assert.equal(forced, 13, 'all 13 tenant tables must have FORCE RLS');
  const trigFns = ['append_only_no_change()', 'audit_insert_check()', 'audit_no_change()', 'companies_seed_roles()', 'enforce_created_by()', 'enforce_document_transition()', 'stock_no_negative()', 'm15_sessions_locked_txn_guard()', 'custody_closed_guard()', 'custody_entry_closed_guard()', 'expense_closed_custody_guard()', 'enforce_chat_sender()'];
  for (const fn of trigFns) {
    for (const role of ['mq_app', 'mq_server']) {
      assert.equal((await owner.query(`select has_function_privilege($1, $2, 'EXECUTE') h`, [role, 'public.' + fn])).rows[0].h, false, `${role} must not execute ${fn}`);
    }
  }
  assert.equal((await owner.query(`select count(*)::int n from information_schema.role_table_grants where table_schema='public' and grantee='mq_server' and privilege_type='DELETE'`)).rows[0].n, 0, 'mq_server must hold no DELETE grant');
  const sess = (await owner.query(`select relrowsecurity rls, relforcerowsecurity force from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and relname='sessions'`)).rows[0];
  assert.deepEqual(sess, { rls: true, force: false }, 'sessions must have RLS without FORCE (L4 defence-in-depth)');
});

// --- T74 (L3): chat sender_id is DB-enforced ---------------------------------
test('M15-T74: chat_messages.sender_id must be the verified session user', async () => {
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`insert into chat_messages(company_id, body, sender_id) values($1,'x',$2)`, [A, u2]); }), '42501');
  const id = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into chat_messages(company_id, body, sender_id) values($1,'صحيح',$2) returning id`, [A, u1])).rows[0].id);
  assert.ok(id);
  // Owner path is exempt (restore, setup-check probes).
  const oc = await owner.query(`insert into chat_messages(company_id, body, sender_id) values($1,'مالك',$2) returning id`, [A, u2]);
  assert.ok(oc.rows[0].id);
});

// --- v4.2 (D-V4-01-R1): adversarial tests for the advisory layer ------------
// The guard now rests on TWO independent sources (OR): the temp-table
// registry (v4.1) and a transaction-scoped advisory lock, class key 727273,
// per-transaction key, re-derived from pg_locks by m15_locked_txn_active().
// Every test below attempts a real bypass and asserts the refusal —
// nothing here is described-only.

// --- T75: RESET ALL / SET ROLE games AFTER the lock -------------------------
test('M15-T75: RESET ALL and SET/RESET ROLE games after the lock still refuse 42501 (advisory layer)', async () => {
  // Temporary EXECUTE grant (T68 pattern) so a refusal under SET ROLE
  // comes from the role guard itself, not from the grant denial.
  await owner.query(`GRANT EXECUTE ON FUNCTION public.set_session_company(text, uuid) TO mq_app`);
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await lockOn(c, s1.hash);
    // RESET ALL clears every GUC (hash, lock_timeout) — the advisory lock
    // is held by the lock manager, not by any GUC, so the guard holds.
    await c.query('RESET ALL');
    await refusedSwitch(c, s1.hash, B);
    // The hash GUC is gone after RESET ALL; re-set it for the checks below.
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A, 'RESET ALL changed nothing');
    // Session-level SET ROLE: the role guard fires FIRST (42501 with the
    // 'only callable' message, not the lock-guard message).
    await c.query('SET ROLE mq_app');
    await c.query('SAVEPOINT sp');
    const e1 = await rejectsWith(c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]), '42501');
    assert.ok(String(e1.message).includes('only callable as mq_server'), `SET ROLE: expected the role-guard message, got: ${e1.message}`);
    await c.query('ROLLBACK TO sp');
    // RESET ROLE restores mq_server — and the LOCK-guard message is back.
    await c.query('RESET ROLE');
    await refusedSwitch(c, s1.hash, B);
    // SET LOCAL ROLE variant of the same sequence.
    await c.query('SET LOCAL ROLE mq_app');
    await c.query('SAVEPOINT sp2');
    const e2 = await rejectsWith(c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]), '42501');
    assert.ok(String(e2.message).includes('only callable as mq_server'), `SET LOCAL ROLE: expected the role-guard message, got: ${e2.message}`);
    await c.query('ROLLBACK TO sp2');
    await c.query('RESET ROLE');
    await refusedSwitch(c, s1.hash, B);
    await c.query('COMMIT');
  } finally {
    await c.end();
    await owner.query(`REVOKE EXECUTE ON FUNCTION public.set_session_company(text, uuid) FROM mq_app`);
  }
  assert.equal((await owner.query(`select has_function_privilege('mq_app', 'public.set_session_company(text, uuid)', 'EXECUTE') h`)).rows[0].h, false, 'the temporary grant is gone again');
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
});

// --- T76: SET ROLE / SET LOCAL ROLE BEFORE the lock -------------------------
test('M15-T76: SET ROLE / SET LOCAL ROLE before the lock refuse the lock itself (42501); after RESET ROLE the lock works', async () => {
  // Temporary EXECUTE grant (T68 pattern): without it the refusal under
  // SET ROLE is the grant denial ("permission denied for function"),
  // which proves nothing about the role guard inside the function.
  await owner.query(`GRANT EXECUTE ON FUNCTION public.lock_active_membership() TO mq_app`);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    // SET LOCAL ROLE before the lock: lock_active_membership refuses
    // (M1 role guard) — the lock is never armed, so no guard state exists.
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query('SET LOCAL ROLE mq_app');
    await c.query('SAVEPOINT sp');
    const e1 = await rejectsWith(c.query(`SELECT public.lock_active_membership()`), '42501');
    assert.ok(String(e1.message).includes('only callable as mq_server'), `expected the role-guard message, got: ${e1.message}`);
    await c.query('ROLLBACK TO sp');
    await c.query('RESET ROLE');
    await c.query(`SELECT public.lock_active_membership()`);
    await refusedSwitch(c, s1.hash, B);
    await c.query('COMMIT');
    // Session-level SET ROLE before the lock: same refusal, same recovery.
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query('SET ROLE mq_app');
    await c.query('SAVEPOINT sp2');
    const e2 = await rejectsWith(c.query(`SELECT public.lock_active_membership()`), '42501');
    assert.ok(String(e2.message).includes('only callable as mq_server'), `expected the role-guard message, got: ${e2.message}`);
    await c.query('ROLLBACK TO sp2');
    await c.query('RESET ROLE');
    await c.query(`SELECT public.lock_active_membership()`);
    await refusedSwitch(c, s1.hash, B);
    await c.query('COMMIT');
  } finally {
    await c.end();
    await owner.query(`REVOKE EXECUTE ON FUNCTION public.lock_active_membership() FROM mq_app`);
  }
  assert.equal((await owner.query(`select has_function_privilege('mq_app', 'public.lock_active_membership()', 'EXECUTE') h`)).rows[0].h, false, 'the temporary grant is gone again');
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
});

// --- T77: registry + pg_locks tamper attempts after DISCARD TEMP ------------
test('M15-T77: after DISCARD TEMP, unlock calls, pg_locks tamper attempts and a fake registry all fail to re-enable a switch', async () => {
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await lockOn(c, s1.hash);
    await c.query('DISCARD TEMP'); // the registry is gone; only the advisory layer holds now
    assert.equal((await c.query(`select to_regclass('pg_temp.m15_locked_txn') r`)).rows[0].r, null, 'registry gone (setup check)');
    // pg_advisory_unlock_all() succeeds — and releases nothing: xact
    // locks are not session-level locks (probe P05).
    await c.query(`SELECT pg_advisory_unlock_all()`);
    await refusedSwitch(c, s1.hash, B);
    // pg_advisory_unlock() with the REAL key (an attacker can compute it
    // from pg_current_xact_id()) also releases nothing (probe P06).
    const un = (await c.query(`SELECT pg_advisory_unlock(727273, hashtext('m15:lock:' || pg_current_xact_id()::text)) u`)).rows[0].u;
    assert.equal(un, false, 'unlock of a transaction-level lock must report false');
    await refusedSwitch(c, s1.hash, B);
    // pg_locks itself cannot be tampered with by an application role.
    for (const q of [`DROP VIEW pg_locks`, `DELETE FROM pg_locks`, `TRUNCATE pg_locks`]) {
      await c.query('SAVEPOINT sp');
      let err: any = null;
      try { await c.query(q); } catch (e) { err = e; }
      assert.ok(err, `${q}: expected a rejection, got success`);
      await c.query('ROLLBACK TO sp');
      await refusedSwitch(c, s1.hash, B);
    }
    // DROP of the (already gone) registry table fails; a fake registry
    // created afterwards is squatted (mq_server-owned) — but the advisory
    // layer is checked FIRST, so the guard message (not the tamper
    // message) is what a switch gets.
    await c.query('SAVEPOINT sp');
    let derr: any = null;
    try { await c.query(`DROP TABLE pg_temp.m15_locked_txn`); } catch (e) { derr = e; }
    assert.ok(derr, 'DROP of the gone registry must fail');
    await c.query('ROLLBACK TO sp');
    await c.query(`CREATE TEMP TABLE pg_temp.m15_locked_txn (xid xid8 NOT NULL PRIMARY KEY, session_hash text NOT NULL, locked_at timestamptz NOT NULL DEFAULT statement_timestamp()) ON COMMIT DELETE ROWS`);
    await refusedSwitch(c, s1.hash, B);
    await c.query('COMMIT');
  } finally { await c.end(); }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A);
});

// --- T78: savepoint sandwiching on the new layer ----------------------------
test('M15-T78: DISCARD TEMP inside a savepoint is undone by ROLLBACK TO (registry restored); ROLLBACK TO pre-lock releases both layers with the work', async () => {
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    // Half 1: DISCARD TEMP inside a post-lock savepoint, then ROLLBACK TO
    // it — the DROP is transactional, so the registry table comes back;
    // the switch is refused before, during, and after (advisory held
    // throughout — a savepoint created AFTER the lock never releases it).
    await lockOn(c, s1.hash);
    await c.query('SAVEPOINT post');
    await c.query('DISCARD TEMP');
    assert.equal((await c.query(`select to_regclass('pg_temp.m15_locked_txn') r`)).rows[0].r, null, 'registry gone inside the savepoint');
    await refusedSwitch(c, s1.hash, B);
    await c.query('ROLLBACK TO post');
    assert.notEqual((await c.query(`select to_regclass('pg_temp.m15_locked_txn') r`)).rows[0].r, null, 'ROLLBACK TO restores the registry table');
    await refusedSwitch(c, s1.hash, B);
    await c.query('COMMIT');
    // Half 2: ROLLBACK TO a PRE-lock savepoint releases BOTH layers AND
    // undoes the locked work (probe P07b; same T57 semantics, now with
    // DISCARD TEMP interleaved).
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query('SAVEPOINT pre');
    await c.query(`SELECT public.lock_active_membership()`);
    await c.query('SET LOCAL ROLE mq_app');
    await c.query(`insert into projects(company_id, code, name, created_by) values($1,'T78-MARKER','marker',$2)`, [A, u1]);
    await c.query('DISCARD TEMP');
    await c.query('ROLLBACK TO pre');
    assert.equal((await owner.query(`select count(*)::int n from projects where code='T78-MARKER'`)).rows[0].n, 0, 'the marker row is gone');
    await c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, B, 'both layers released with the work: the switch is allowed');
    await c.query(`SELECT public.lock_active_membership()`);
    await refusedSwitch(c, s1.hash, A);
    await c.query('ROLLBACK');
  } finally { await c.end(); }
  assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A, 'the rolled-back switch did not persist');
});

// --- T79: second-connection timing + same-session concurrent locks ----------
test('M15-T79: two concurrent locks on the SAME session do not block (per-xid keys); a second-connection revoke with a short lock_timeout fails 55P03; a switch waits then applies', async () => {
  // Part A: same-session concurrent locks (the P19 behaviour at API level).
  // In v4.1 both locks succeed (FOR SHARE is compatible); a per-session
  // advisory key would have serialized them — the per-xid key must not.
  const h1 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await h1.connect();
  const h2 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await h2.connect();
  try {
    await lockOn(h1, s1.hash);
    await h1.query('SET LOCAL ROLE mq_app');
    const second = notSettled((async () => { await lockOn(h2, s1.hash); await h2.query('SET LOCAL ROLE mq_app'); })());
    await sleep(500);
    assert.equal(second.done, true, 'the second same-session lock must NOT have blocked');
    await second.promise;
    assert.deepEqual((await h1.query(`select code from projects order by code`)).rows.map((r: any) => r.code), ['A-1', 'A-10', 'A-9']);
    assert.deepEqual((await h2.query(`select code from projects order by code`)).rows.map((r: any) => r.code), ['A-1', 'A-10', 'A-9']);
    await h1.query('COMMIT');
    await h2.query('COMMIT');
  } finally { await h1.end(); await h2.end(); }
  // Part B: second-connection REVOKE with a 300ms lock_timeout → 55P03
  // (T62 pinned this for a switch and a membership UPDATE; the revoke
  // path blocks on the same SHARE pin).
  const sx = await mkSession(srv, u1);
  await srv.query(`SELECT public.set_session_company($1,$2)`, [sx.hash, A]);
  const holder = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder.connect();
  const other = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await other.connect();
  try {
    await lockOn(holder, sx.hash);
    await holder.query('SET LOCAL ROLE mq_app');
    await other.query('BEGIN');
    await other.query(`SELECT set_config('app.session_token_hash', $1, true)`, [sx.hash]);
    await other.query(`SET LOCAL lock_timeout='300ms'`);
    const t0 = Date.now();
    await rejectsWith(other.query(`SELECT public.revoke_session_by_hash($1)`, [sx.hash]), '55P03');
    assert.ok(Date.now() - t0 >= 250, 'the revoke must have waited ~300ms before 55P03');
    await other.query('ROLLBACK');
    await holder.query('COMMIT');
  } finally { await holder.end(); await other.end(); }
  assert.equal((await srv.query(`select * from get_session_by_hash($1)`, [sx.hash])).rows.length, 1, 'the 55P03 revoke changed nothing');
  // Part C: second-connection switch with the 5s lock_timeout waits, then
  // applies after COMMIT — with explicit timing bounds (T51 proves the
  // wait; this pins the latency: waited > 500ms, applied < 2s after COMMIT).
  const holder2 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await holder2.connect();
  const switcher = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await switcher.connect();
  try {
    await lockOn(holder2, s1.hash);
    await holder2.query('SET LOCAL ROLE mq_app');
    await switcher.query(`SET lock_timeout = '5s'`);
    const attempt = notSettled(switcher.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]));
    await sleep(700);
    assert.equal(attempt.done, false, 'the second-connection switch must still be blocked while the txn is open');
    await holder2.query('COMMIT');
    const t1 = Date.now();
    await attempt.promise;
    assert.ok(Date.now() - t1 < 2000, 'the switch must apply promptly after COMMIT');
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B);
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  } finally { await holder2.end(); await switcher.end(); }
});

// --- T80: no leaked guard state — fresh connection AND reused pooled backend
test('M15-T80: COMMIT/ROLLBACK leave no leaked guard state on a FRESH connection or on the SAME pooled backend (incl. after DISCARD TEMP)', async () => {
  // (i) FRESH connection: a locked COMMIT on one backend never affects a
  // brand-new backend.
  const c1 = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c1.connect();
  try { await lockOn(c1, s1.hash); await c1.query('COMMIT'); } finally { await c1.end(); }
  const fresh = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await fresh.connect();
  try {
    await fresh.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B, 'a fresh connection switches fine after a locked COMMIT elsewhere');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  } finally { await fresh.end(); }
  // (ii) SAME pooled backend, reused: lock with DISCARD TEMP, COMMIT,
  // lock AGAIN on the same backend (the temp table is re-created, the
  // advisory lock re-armed), guarded call refused again, COMMIT, then a
  // plain switch works.
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await lockOn(c, s1.hash);
    await c.query('DISCARD TEMP');
    await c.query('COMMIT');
    await lockOn(c, s1.hash);
    await refusedSwitch(c, s1.hash, B);
    await c.query('COMMIT');
    await c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B, 'plain switch works on the reused backend after the second COMMIT');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
    // (iii) Same backend, ROLLBACK path: lock, ROLLBACK, plain switch works.
    await lockOn(c, s1.hash);
    await c.query('ROLLBACK');
    await c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B, 'plain switch works on the reused backend after a locked ROLLBACK');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
    // (iv) Session-level GUC poison plus DISCARD TEMP do not leak either.
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.m15_locked_txn', '1', false)`); // session-level poison
    await c.query('DISCARD TEMP');
    await c.query('COMMIT');
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, B, 'GUC poison + DISCARD TEMP in the previous txn do not leak');
    await c.query('COMMIT');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
    await c.query(`RESET app.m15_locked_txn`);
  } finally { await c.end(); }
});

// --- T81: advisory-layer independence + classid specificity ------------------
test('M15-T81: a directly-taken class-727273 advisory lock alone refuses a switch (fail-closed); class-727271/727272 locks do not', async () => {
  await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    // No lock_active_membership() call at all — just the advisory lock,
    // taken directly as mq_server. The guard must still refuse: the
    // advisory layer gates the guard independently of the registry.
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query(`SELECT pg_advisory_xact_lock(727273, 4242)`);
    await refusedSwitch(c, s1.hash, B);
    await c.query('COMMIT');
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, A, 'the direct advisory lock refused the switch');
    // The other class keys (M4 login/revoke 727271, M5 owners 727272)
    // must NOT trip the guard: a switch succeeds with both held.
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.session_token_hash', $1, true)`, [s1.hash]);
    await c.query(`SELECT pg_advisory_xact_lock(727271, 4242)`);
    await c.query(`SELECT pg_advisory_xact_lock(727272, 4242)`);
    await c.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, B]);
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, B, 'M4/M5 advisory locks do not trip the lock guard');
    await c.query('COMMIT');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  } finally { await c.end(); }
});

// --- T82: sessions trigger after DISCARD TEMP --------------------------------
test('M15-T82: the sessions trigger still blocks a direct UPDATE after DISCARD TEMP (advisory layer, not the registry)', async () => {
  // Same probe as T59 (DEFINER function UPDATEing sessions with NO helper
  // check), but with the registry destroyed first: the trigger must fire
  // on the advisory layer alone.
  await owner.query(`CREATE OR REPLACE FUNCTION public.m15_test_probe_switch(p_hash text, p_company uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN UPDATE public.sessions SET active_company_id = p_company WHERE token_hash = p_hash; END $$`);
  await owner.query(`GRANT EXECUTE ON FUNCTION public.m15_test_probe_switch(text, uuid) TO mq_server`);
  const c = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` }); await c.connect();
  try {
    await lockOn(c, s1.hash);
    await c.query('DISCARD TEMP');
    assert.equal((await c.query(`select to_regclass('pg_temp.m15_locked_txn') r`)).rows[0].r, null, 'registry gone (setup check)');
    await c.query('SAVEPOINT sp');
    const e = await rejectsWith(c.query(`SELECT public.m15_test_probe_switch($1,$2)`, [s1.hash, B]), '42501');
    assert.ok(String(e.message).includes(GUARD_MSG), `expected the guard message from the trigger, got: ${e.message}`);
    await c.query('ROLLBACK TO sp');
    assert.equal((await c.query(`select public.verified_company_id() co`)).rows[0].co, A, 'the row is unchanged');
    await c.query('COMMIT');
    await c.query(`SELECT public.m15_test_probe_switch($1,$2)`, [s1.hash, B]);
    assert.equal((await srv.query(`SELECT * FROM public.get_session_by_hash($1)`, [s1.hash])).rows[0].active_company_id, B, 'the probe works outside a locked txn');
    await srv.query(`SELECT public.set_session_company($1,$2)`, [s1.hash, A]);
  } finally {
    await c.end();
    await owner.query(`DROP FUNCTION IF EXISTS public.m15_test_probe_switch(text, uuid)`);
  }
});

// --- T83: Section L advisory self-checks, asserted as tests -------------------
test('M15-T83: lock_active_membership arms the class-727273 advisory lock and the helper re-derives it from pg_locks', async () => {
  // Same subquery pattern as T65 (ordinary functions first, so the
  // planner never evaluates pg_get_functiondef on an aggregate).
  const lockAdv = (await owner.query(`select count(*)::int n from (select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f') f where pg_get_functiondef(f.oid) like '%pg_advisory_xact_lock(727273%' and pg_get_functiondef(f.oid) like '%lock_active_membership%'`)).rows[0].n;
  assert.equal(lockAdv, 1, 'lock_active_membership must take the class-727273 advisory xact lock');
  // NOTE: count by proname, not by LIKE on the name — the name also
  // appears in the three guarded functions and the trigger function,
  // which call the helper (a LIKE count is 5, not 1).
  const helperLocks = (await owner.query(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='m15_locked_txn_active'`)).rows[0].n;
  assert.equal(helperLocks, 1, 'm15_locked_txn_active must exist exactly once (setup check)');
  const helperSrc = (await owner.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='m15_locked_txn_active'`)).rows[0].d;
  assert.ok(helperSrc.includes('pg_locks'), 'the helper must read pg_locks');
  assert.ok(helperSrc.includes('classid = 727273'), 'the helper must filter on classid 727273');
  assert.ok(!helperSrc.includes('virtualtransaction'), 'the helper must NOT filter on virtualtransaction (probe: it cannot discriminate the lock levels)');
  const trig = (await owner.query(`select count(*)::int n from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='sessions' and t.tgname='m15_sessions_no_mutation_in_locked_txn'`)).rows[0].n;
  assert.equal(trig, 1, 'the sessions locked-transaction trigger must exist');
});

// --- T84–T91 (v4.2, Worker 2 — H2 cert:pay, M1 §4.4.3) ---------------------
// This file has no HTTP server, so these tests assert the DATABASE layer
// the pay route relies on (catalog, column, CHECKs, transition). The HTTP
// behaviour — pay without cert:pay -> 403, pay by the approver -> 403,
// pay of an unapproved or already-paid certificate -> 409, and the
// two-user happy path through the API — is covered by the companion
// server-integration test in apps/api/tests/contracts.test.ts.
// Actors: u1 is owner of A (session s1, company A); u3 has no company in
// the setup and is made an admin of A in T86, so u3 is a second cert:pay
// holder distinct from the approver u1. (owner/admin hold every
// permission through '*'; see T84.)
let sPay: any; // u3's payer session, minted in T86 (see the note there).

test('M15-T84: cert:pay exists in the catalog with the corrected cert:approve description; no seeded role holds cert:approve/pay explicitly; owner+admin hold them through *; 83 rows still', async () => {
  const pay = (await owner.query(`select description_ar from permissions where key='cert:pay'`)).rows[0];
  assert.ok(pay, 'cert:pay must exist in permissions');
  assert.equal(pay.description_ar, 'تنفيذ دفع المستخلص المعتمد');
  const appr = (await owner.query(`select description_ar from permissions where key='cert:approve'`)).rows[0];
  assert.equal(appr.description_ar, 'اعتماد المستخلص', 'cert:approve must no longer claim payment');
  for (const co of [A, B]) {
    const explicit = (await owner.query(`select count(*)::int n from role_permissions where company_id=$1 and permission in ('cert:approve','cert:pay')`, [co])).rows[0].n;
    assert.equal(explicit, 0, 'no seeded role holds cert:approve or cert:pay explicitly (only owner/admin via *)');
    const star = (await owner.query(`select count(*)::int n from role_permissions where company_id=$1 and role_key in ('owner','admin') and permission='*'`, [co])).rows[0].n;
    assert.equal(star, 2, 'owner and admin hold * (which implies cert:approve and cert:pay)');
    const total = (await owner.query(`select count(*)::int n from role_permissions where company_id=$1`, [co])).rows[0].n;
    assert.equal(total, 83, '§M adds zero role_permissions rows on a fresh database (T06/T29 invariant)');
  }
});

test('M15-T85: payment_certificates.paid_by exists (nullable uuid, FK to users) with both CHECKs', async () => {
  const col = (await owner.query(`select is_nullable, data_type from information_schema.columns where table_schema='public' and table_name='payment_certificates' and column_name='paid_by'`)).rows[0];
  assert.ok(col, 'paid_by column must exist');
  assert.equal(col.is_nullable, 'YES', 'paid_by must be nullable (no backfill inventing history)');
  assert.equal(col.data_type, 'uuid');
  const fk = (await owner.query(`select count(*)::int n from pg_constraint where conrelid='payment_certificates'::regclass and contype='f' and conname='payment_certificates_paid_by_fkey'`)).rows[0].n;
  assert.equal(fk, 1, 'paid_by must reference users(id)');
  for (const name of ['payment_certificates_paid_by_ne_approver', 'payment_certificates_paid_needs_payer']) {
    const n = (await owner.query(`select count(*)::int n from pg_constraint where conname=$1 and contype='c'`, [name])).rows[0].n;
    assert.equal(n, 1, name + ' CHECK must exist');
  }
  // The CHECK bodies say what they enforce (not just that a row exists).
  const defs = (await owner.query(`select conname, pg_get_constraintdef(oid) d from pg_constraint where conname in ('payment_certificates_paid_by_ne_approver','payment_certificates_paid_needs_payer') order by conname`)).rows;
  assert.ok(defs.find((r: any) => r.conname === 'payment_certificates_paid_by_ne_approver').d.includes('paid_by <> approved_by'), 'payer must differ from approver');
  assert.ok(defs.find((r: any) => r.conname === 'payment_certificates_paid_needs_payer').d.includes("status <> 'paid'"), 'paid status must require a payer');
});

test('M15-T86: approve by u1 (owner) then pay by u3 (admin, a different cert:pay holder) succeeds; paid_by/paid_at recorded, approver unchanged', async () => {
  // u3 becomes a second cert:pay holder in A (admin holds *). NOTE: the
  // setup session s3 is DEAD by design — T15 revoked all of u3's other
  // sessions (revoke_other_sessions) — so a fresh session is minted here
  // and kept in sPay for T87–T90.
  await owner.query(`insert into memberships(user_id, company_id, role) values($1,$2,'admin')`, [u3, A]);
  sPay = await mkSession(srv, u3);
  await srv.query(`SELECT public.set_session_company($1,$2)`, [sPay.hash, A]);
  // draft -> submitted -> approved (draft -> approved is not an allowed
  // transition). Totals are left NULL on purpose: this test is about
  // payer vs approver, not totals (T69 covers totals freezing).
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='submitted' where id=$1`, [certA]); });
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='approved', approved_by=$2, approved_at=now() where id=$1`, [certA, u1]); });
  let row = (await owner.query(`select status, approved_by, paid_by, paid_at from payment_certificates where id=$1`, [certA])).rows[0];
  assert.equal(row.status, 'approved'); assert.equal(row.approved_by, u1); assert.equal(row.paid_by, null);
  await tenantTx(srv, sPay.hash, async (c) => { await c.query(`update payment_certificates set status='paid', paid_at=now(), paid_by=$2 where id=$1`, [certA, u3]); });
  row = (await owner.query(`select status, approved_by, paid_by, paid_at, gross from payment_certificates where id=$1`, [certA])).rows[0];
  assert.equal(row.status, 'paid', 'approved -> paid by a different cert:pay holder');
  assert.equal(row.approved_by, u1, 'approver unchanged by payment');
  assert.equal(row.paid_by, u3, 'payer recorded on the certificate row');
  assert.ok(row.paid_at, 'paid_at recorded');
  assert.equal(row.gross, null, 'payment does not change the approved amounts (none set on this draft-origin cert)');
});

test('M15-T87: pay with paid_by = approved_by is refused 23514 (payer must differ from approver); the certificate stays approved', async () => {
  const cc = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into payment_certificates(company_id, contract_id, seq, period_end, created_by) values($1,$2,40,'2026-12-31',$3) returning id`, [A, contractA, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='submitted', gross=1000, total=1000 where id=$1`, [cc]); });
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='approved', approved_by=$2, approved_at=now() where id=$1`, [cc, u1]); });
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='paid', paid_at=now(), paid_by=$2 where id=$1`, [cc, u1]); }), '23514');
  const row = (await owner.query(`select status, approved_by, paid_by from payment_certificates where id=$1`, [cc])).rows[0];
  assert.equal(row.status, 'approved'); assert.equal(row.approved_by, u1); assert.equal(row.paid_by, null);
});

test('M15-T88: pay without paid_by is refused 23514 (a paid certificate must record its payer); the certificate stays approved', async () => {
  const cc = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into payment_certificates(company_id, contract_id, seq, period_end, created_by) values($1,$2,41,'2026-12-31',$3) returning id`, [A, contractA, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='submitted', gross=1000, total=1000 where id=$1`, [cc]); });
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='approved', approved_by=$2, approved_at=now() where id=$1`, [cc, u1]); });
  // The pre-v4.2 server wrote exactly this (paid_at, no payer) — it is no longer representable.
  await rejectsWith(tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='paid', paid_at=now() where id=$1`, [cc]); }), '23514');
  const row = (await owner.query(`select status, paid_by from payment_certificates where id=$1`, [cc])).rows[0];
  assert.equal(row.status, 'approved'); assert.equal(row.paid_by, null);
  // ...and the same certificate pays fine once a (different) payer is recorded.
  await tenantTx(srv, sPay.hash, async (c) => { await c.query(`update payment_certificates set status='paid', paid_at=now(), paid_by=$2 where id=$1`, [cc, u3]); });
  assert.equal((await owner.query(`select status from payment_certificates where id=$1`, [cc])).rows[0].status, 'paid');
});

test('M15-T89: payment of an unapproved certificate is refused 23514 (draft and submitted)', async () => {
  const draft = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into payment_certificates(company_id, contract_id, seq, period_end, created_by) values($1,$2,42,'2026-12-31',$3) returning id`, [A, contractA, u1])).rows[0].id);
  await rejectsWith(tenantTx(srv, sPay.hash, async (c) => { await c.query(`update payment_certificates set status='paid', paid_at=now(), paid_by=$2 where id=$1`, [draft, u3]); }), '23514');
  const sub = await tenantTx(srv, s1.hash, async (c) => (await c.query(`insert into payment_certificates(company_id, contract_id, seq, period_end, created_by) values($1,$2,43,'2026-12-31',$3) returning id`, [A, contractA, u1])).rows[0].id);
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='submitted', gross=1000, total=1000 where id=$1`, [sub]); });
  await rejectsWith(tenantTx(srv, sPay.hash, async (c) => { await c.query(`update payment_certificates set status='paid', paid_at=now(), paid_by=$2 where id=$1`, [sub, u3]); }), '23514');
  assert.equal((await owner.query(`select status from payment_certificates where id=$1`, [draft])).rows[0].status, 'draft');
  assert.equal((await owner.query(`select status from payment_certificates where id=$1`, [sub])).rows[0].status, 'submitted');
});

test('M15-T90: pay twice is refused 23514 — a paid certificate is frozen (OBSERVED behaviour, no new rule)', async () => {
  // certA was paid in T86 (paid_by u3). A second pay is a same-status
  // edit of a frozen row, and a return to approved is a forbidden
  // transition — both 23514 at the database level. At the HTTP level the
  // server refuses the second pay with 409 first (its from-state check),
  // verified in contracts.test.ts; the DB refusal here is the backstop.
  assert.equal((await owner.query(`select status, paid_by from payment_certificates where id=$1`, [certA])).rows[0].status, 'paid');
  await rejectsWith(tenantTx(srv, sPay.hash, async (c) => { await c.query(`update payment_certificates set paid_at=now() where id=$1`, [certA]); }), '23514');
  await rejectsWith(tenantTx(srv, sPay.hash, async (c) => { await c.query(`update payment_certificates set status='approved' where id=$1`, [certA]); }), '23514');
  const row = (await owner.query(`select status, approved_by, paid_by from payment_certificates where id=$1`, [certA])).rows[0];
  assert.equal(row.status, 'paid'); assert.equal(row.approved_by, u1); assert.equal(row.paid_by, u3);
});

test('M15-T91: the §M propagation grants cert:pay to a role that explicitly holds cert:approve (idempotent; cleaned up)', async () => {
  const before = (await owner.query(`select count(*)::int n from role_permissions where company_id=$1 and permission='cert:pay'`, [A])).rows[0].n;
  assert.equal(before, 0, 'no explicit cert:pay rows before the propagation on a fresh database');
  try {
    await owner.query(`insert into role_permissions(company_id, role_key, permission) values($1,'accountant','cert:approve')`, [A]);
    // The migration's propagation statement, verbatim.
    await owner.query(`INSERT INTO role_permissions(company_id, role_key, permission) SELECT company_id, role_key, 'cert:pay' FROM role_permissions WHERE permission = 'cert:approve' ON CONFLICT DO NOTHING`);
    const got = (await owner.query(`select count(*)::int n from role_permissions where company_id=$1 and role_key='accountant' and permission='cert:pay'`, [A])).rows[0].n;
    assert.equal(got, 1, 'an explicit cert:approve holder gains cert:pay');
    await owner.query(`INSERT INTO role_permissions(company_id, role_key, permission) SELECT company_id, role_key, 'cert:pay' FROM role_permissions WHERE permission = 'cert:approve' ON CONFLICT DO NOTHING`);
    const again = (await owner.query(`select count(*)::int n from role_permissions where company_id=$1 and role_key='accountant' and permission='cert:pay'`, [A])).rows[0].n;
    assert.equal(again, 1, 'propagation is idempotent');
  } finally {
    await owner.query(`delete from role_permissions where company_id=$1 and role_key='accountant' and permission in ('cert:approve','cert:pay')`, [A]);
  }
  assert.equal((await owner.query(`select count(*)::int n from role_permissions where company_id=$1`, [A])).rows[0].n, 83, 'cleanup restores the exact 83-row count');
});
