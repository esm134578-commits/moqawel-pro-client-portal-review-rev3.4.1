// M1.5 core acceptance tests, v4 (SQL-level, no HTTP server).
//
// Runs the PROPOSED migration 0010_m15_core.sql (version 4.0) against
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
// Canonical copy lives in the review package v3:
//   <goals>/moqawel-pro-continuation/files/moqawel-pro-M15-core-review-20261201-v3/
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
  assert.equal((await owner.query(`select count(*)::int n from role_permissions where company_id=$1`, [A])).rows[0].n > 0, true);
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
  await tenantTx(srv, s1.hash, async (c) => { await c.query(`update payment_certificates set status='paid', paid_at=now() where id=$1`, [cc]); });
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
  assert.equal(pols.length, 21);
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
  assert.ok((await root2m.query(`select count(*)::int n from role_permissions where company_id=$1`, [C])).rows[0].n > 0);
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
