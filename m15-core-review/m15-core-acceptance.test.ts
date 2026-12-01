// M1.5 core acceptance tests (SQL-level, no HTTP server).
//
// Runs the PROPOSED migration 0010_m15_core.sql (from the review package —
// NOT from the repo) against embedded Postgres, after 0001-0009, and checks
// every design decision of the M1.5 core: roles, verified session context,
// RLS on the four tables, Bootstrap closure, audit identity, document
// transitions, created_by enforcement, append-only ledgers, and the grant
// matrix. Also checks the migration on a second database owned by a
// NON-superuser, non-BYPASSRLS owner (the setup-check shape), and checks
// that a broken 0010 applies atomically (nothing left behind).
//
// Canonical copy lives in the review package:
//   ~/workspace/your_files/moqawel-pro-M15-core-review-20261201/
// This file is run from a TEMPORARY copy in apps/api/tests/ and removed
// afterwards; the package copy is the reference.
import test from 'node:test'; import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres'; import pg from 'pg';
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { migrate } from '../../../scripts/migrate.mjs';

const PKG = '/home/hatch/workspace/your_files/moqawel-pro-M15-core-review-20261201';
const REPO = '/home/hatch/workspace/moqawel-redesign/moqawel-pro';
const dir = '/tmp/mq-m15-pg-' + process.pid; const port = 54361;
const epg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port, persistent: false, createPostgresUser: typeof process.getuid === 'function' && process.getuid() === 0 });
// Second cluster for the non-superuser owner: on one cluster, mq_app already
// exists (created by the superuser), so a second owner could never get ADMIN
// on it and 0009's GRANT would fail with 42501. A fresh Neon project is its
// own cluster, where the owner creates mq_app itself and holds ADMIN — so
// the towner database lives on its own embedded instance (port 54362).
const dir2 = '/tmp/mq-m15b-pg-' + process.pid; const port2 = 54362;
const epg2 = new EmbeddedPostgres({ databaseDir: dir2, user: 'postgres', password: 'pw', port: port2, persistent: false, createPostgresUser: typeof process.getuid === 'function' && process.getuid() === 0 });
const mainUrl = `postgres://postgres:pw@127.0.0.1:${port}/postgres`;
const townerUrl = `postgres://towner:towner-pw@127.0.0.1:${port2}/m15b`;
const atomicUrl = `postgres://postgres:pw@127.0.0.1:${port}/m15atomic`;
const migDir = '/tmp/mq-m15-mig-' + process.pid;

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

test.before(async () => {
  // Build a temp migrations dir: 0001-0009 from the repo + proposed 0010.
  fs.mkdirSync(migDir, { recursive: true });
  for (const f of fs.readdirSync(path.join(REPO, 'db/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    fs.copyFileSync(path.join(REPO, 'db/migrations', f), path.join(migDir, f));
  }
  fs.copyFileSync(path.join(PKG, '0010_m15_core.sql'), path.join(migDir, '0010_m15_core.sql'));
  await epg.initialise(); await epg.start();
  await epg2.initialise(); await epg2.start();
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
});

test.after(async () => {
  await srv?.end(); await owner?.end(); await towner?.end(); await townerSrv?.end(); await root2?.end(); await root2m?.end();
  await epg.stop(); await epg2.stop();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dir2, { recursive: true, force: true }); fs.rmSync(migDir, { recursive: true, force: true });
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
test('M15-T02: roles have the least-privilege attributes', async () => {
  const r = (await owner.query(`select rolname, rolcanlogin, rolinherit, rolbypassrls, rolcreaterole, rolcreatedb, rolsuper from pg_roles where rolname in ('mq_app','mq_server','mq_ops') order by rolname`)).rows;
  const byName = Object.fromEntries(r.map((x: any) => [x.rolname, x]));
  assert.equal(byName.mq_app.rolcanlogin, false); assert.equal(byName.mq_app.rolinherit, false);
  assert.equal(byName.mq_server.rolcanlogin, true); assert.equal(byName.mq_server.rolinherit, false);
  assert.equal(byName.mq_server.rolbypassrls, false); assert.equal(byName.mq_server.rolcreaterole, false);
  assert.equal(byName.mq_ops.rolcanlogin, true); assert.equal(byName.mq_ops.rolinherit, false);
  assert.equal(byName.mq_ops.rolbypassrls, false);
  const m = (await owner.query(`select pg_get_userbyid(member) m, admin_option, inherit_option, set_option from pg_auth_members where roleid='mq_server'::regrole`)).rows;
  assert.equal(m.length, 0, 'mq_server must have no members');
  const g = (await owner.query(`select pg_get_userbyid(member) m, admin_option, inherit_option, set_option from pg_auth_members where roleid='mq_app'::regrole and member='mq_server'::regrole`)).rows;
  assert.equal(g.length, 1); assert.equal(g[0].admin_option, false); assert.equal(g[0].inherit_option, false); assert.equal(g[0].set_option, true);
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
test('M15-T16: mq_ops writes named system events only', async () => {
  const ops = new pg.Client({ connectionString: `postgres://mq_ops:mq-ops-pw@127.0.0.1:${port}/postgres` }); await ops.connect();
  try {
    await ops.query(`insert into audit_log(action) values('system.backup')`);
    await rejectsWith(ops.query(`insert into audit_log(company_id, actor_user_id, action) values($1,$2,'project.create')`, [A, u1]), '42501');
    await rejectsWith(ops.query(`insert into audit_log(action) values('ops.something')`), '42501');
    await rejectsWith(ops.query(`select count(*) from sessions`), '42501');
    await rejectsWith(ops.query(`insert into company_roles(company_id, key, name_ar) values($1,'x','y')`, [A]), '42501');
    // mq_ops CAN read the row back through its own SELECT policy
    // (audit_log_ops_select); the tenant policy hides NULL-company rows
    // from mq_app / mq_server only.
    assert.equal((await ops.query(`select count(*)::int n from audit_log where action='system.backup'`)).rows[0].n, 1);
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
  const badDir = '/tmp/mq-m15-mig-bad-' + process.pid;
  fs.mkdirSync(badDir, { recursive: true });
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
