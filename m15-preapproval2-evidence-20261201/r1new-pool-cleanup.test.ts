// R1-NEW pool cleanup proof (M1.5 pre-approval-2 evidence, Worker 1).
//
// R1-NEW (v4.2 §8 residual): a session-level advisory lock with class key
// 727273 deliberately taken on a pooled backend makes every LATER tenant
// transaction on that backend refuse 42501 (fail-closed) until the backend
// is dropped — availability-only, never a bypass; it needs arbitrary SQL
// as mq_server with the exact key, and no legitimate code takes a
// session-level 727273 lock (M4/M5 use xact locks 727271/727272).
//
// This file proves, at HTTP level through buildServer, that the pool
// cleans up after such a taint: the tainted backend is discarded and the
// next guarded session operation(s) succeed on a fresh backend.
//
// Victim analysis (verified against 0010 v4.2, not assumed): the guard
// m15_locked_txn_active() is consulted ONLY by set_session_company,
// revoke_session_by_hash, revoke_other_sessions, and the
// m15_sessions_no_mutation_in_locked_txn trigger — i.e. by SWITCH,
// LOGOUT and CHANGE-PASSWORD (revoke-other-sessions). Ordinary tenant
// reads/writes never consult the guard: lock_active_membership() does
// not check it, so a tenant request SUCCEEDS on a tainted backend and
// cannot be the proof. The proof therefore switches companies, logs
// out, and changes the password after a taint — those are the operations
// that fail 403/401 on a tainted backend without the cleanup.
//
// HOW TO RUN (from the repository root):
//   MQ_M15_MIGRATION=/path/to/0010_m15_core.sql \
//   MQ_M15_MIGRATION_SHA256=b8c1a6a45a1e5376baaa0dc2cc7f320959e3119ca8cf9860011b9da59a6ea7c8 \
//   node --import tsx --test apps/api/tests/r1new-pool-cleanup.test.ts
// (Same shape as the other 0010-dependent files: MQ_M15_MIGRATION is the
// proposed migration; when unset it defaults to
// <repo>/db/migrations/0010_m15_core.sql — the state after the migration
// has been registered on the test branch. The SHA-256 variable is
// asserted when set, so a stale copy cannot pass silently.)
// The file is part of the committed suite (npm test) on the test branch.
//
// The app pool is capped at max:1 so the tainted backend is GUARANTEED to
// be the backend the next request reuses — without the cleanup the next
// request deterministically fails 403, with it deterministically succeeds.
// Embedded Postgres on port 54371 (no clash with 54343/54351/54361-54363).
// Temp dirs use os.tmpdir() (set TMPDIR to a workspace-disk dir when
// running; /tmp is 512MB).
import test from 'node:test'; import assert from 'node:assert/strict';
import EmbeddedPostgres from 'embedded-postgres'; import pg from 'pg'; import fs from 'node:fs';
import path from 'node:path'; import os from 'node:os'; import { fileURLToPath } from 'node:url';
import { migrate } from '../../../scripts/migrate.mjs'; import { buildServer } from '../src/server.ts';
import crypto from 'node:crypto'; import { normalizePhone, validPhone, sha } from '../src/auth.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-r1new-pg-'));
const port = Number(process.env.MQ_R1NEW_PORT ?? 54371);
const epg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port, persistent: false, createPostgresUser: typeof process.getuid === 'function' && process.getuid() === 0 });
let pool: pg.Pool; let appPool: pg.Pool; let app: ReturnType<typeof buildServer>;
const url = `postgres://postgres:pw@127.0.0.1:${port}/postgres`;
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MIGRATION_FILE = process.env.MQ_M15_MIGRATION ?? path.join(REPO, 'db', 'migrations', '0010_m15_core.sql');
const MIGRATION_SHA256 = process.env.MQ_M15_MIGRATION_SHA256 ?? null;
const APP_PW = 'mq-server-pw';
const appUrl = `postgres://mq_server:${APP_PW}@127.0.0.1:${port}/postgres`;
const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-r1new-mig-'));
const TAINT_KEY = 424242; // arbitrary objid for the simulated session-level lock
async function buildMigDir() {
  assert.ok(fs.existsSync(MIGRATION_FILE), `proposed migration not found: ${MIGRATION_FILE}`);
  const migSha = crypto.createHash('sha256').update(fs.readFileSync(MIGRATION_FILE)).digest('hex');
  console.log(`R1NEW: testing migration file ${MIGRATION_FILE} sha256=${migSha}`);
  if (MIGRATION_SHA256) assert.equal(migSha, MIGRATION_SHA256, 'migration file SHA-256 mismatch (stale copy?)');
  assert.equal(path.basename(MIGRATION_FILE), '0010_m15_core.sql');
  for (const f of fs.readdirSync(path.join(REPO, 'db', 'migrations')).filter((f) => f.endsWith('.sql')).sort()) fs.copyFileSync(path.join(REPO, 'db', 'migrations', f), path.join(migDir, f));
  fs.copyFileSync(MIGRATION_FILE, path.join(migDir, '0010_m15_core.sql'));
}
const PW = 'test-password-123';
const call = async (method: string, path: string, token?: string, body?: any) => {
  const headers: any = token ? { authorization: 'Bearer ' + token } : {};
  if (method === 'POST' && path === '/api/companies') headers['idempotency-key'] = crypto.randomUUID();
  const r = await app.inject({ method: method as any, url: path, headers, payload: body });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
};
const inviteCodes = new Map<string, string>();
function inviteFor(phone: string): string {
  const n = normalizePhone(phone);
  if (!validPhone(n)) throw new Error('inviteFor: phone does not normalize to E.164: ' + phone);
  let c = inviteCodes.get(n);
  if (!c) {
    c = crypto.randomBytes(32).toString('base64url');
    inviteCodes.set(n, c);
    const cur = process.env.PREVIEW_SIGNUP_INVITES;
    process.env.PREVIEW_SIGNUP_INVITES = cur ? cur + ',' + n + '=' + c : n + '=' + c;
  }
  return c;
}
async function mkUser(phone: string, name: string) {
  const s = await call('POST', '/api/auth/signup', undefined, { phone, password: PW, full_name: name, invite: inviteFor(phone) }); assert.equal(s.status, 201);
  const l = await call('POST', '/api/auth/login', undefined, { phone, password: PW }); assert.equal(l.status, 200);
  return { id: s.body.id as string, token: l.body.token as string };
}
// Session-level 727273 lock present on the backend serving THIS client?
async function backendHasSessionLock(c: pg.PoolClient): Promise<boolean> {
  return (await c.query(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted AND classid=727273) AS t`)).rows[0].t;
}
// Deliberately taint one pooled backend (R1-NEW simulation): take a
// SESSION-level advisory lock 727273 on it, then release the client
// healthy — exactly what an arbitrary-SQL holder would leave behind.
async function taintOneBackend(): Promise<number> {
  const c = await appPool.connect();
  try {
    const pid = (await c.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid;
    await c.query(`SELECT pg_advisory_lock(727273, $1)`, [TAINT_KEY]);
    assert.equal(await backendHasSessionLock(c), true, 'setup: session lock is held before release');
    return pid;
  } finally { c.release(); }
}
let u1: any; let C1: string; let C2: string;
let failed = false; let setupDone = false;
test.afterEach((t) => { if (t.passed === false) failed = true; });
test.before(async () => {
  await buildMigDir();
  await epg.initialise(); await epg.start(); pool = new pg.Pool({ connectionString: url });
  assert.deepEqual(await migrate(url, migDir), ['0001_foundation.sql', '0002_sessions_projects.sql', '0003_files_chat.sql', '0004_roles_edit_delete.sql', '0005_contracts_boq_certificates.sql', '0006_expenses_custody.sql', '0007_no_self_approval_owed.sql', '0008_stock.sql', '0009_app_role_membership.sql', '0010_m15_core.sql']);
  await pool.query(`ALTER ROLE mq_server LOGIN PASSWORD '${APP_PW}'`);
  // max:1 forces every checkout onto the SAME backend unless the pool
  // discards it — the taint cannot hide behind another backend.
  appPool = new pg.Pool({ connectionString: appUrl, max: 1 });
  app = buildServer(appPool);
  u1 = await mkUser('+200000000031', 'مستخدم الإثبات');
  const c1 = await call('POST', '/api/companies', u1.token, { name_ar: 'شركة الإثبات', currency: 'EGP' }); assert.equal(c1.status, 201, 'setup: company create');
  C1 = c1.body.id;
  assert.equal(C1.length, 36);
  // A fresh session has no active company; tenant() refuses without one —
  // switch first so the proof requests actually reach the lock. u1 owns a
  // SECOND company too, so the proof can switch between two live targets.
  const sw = await call('POST', '/api/session/company', u1.token, { company_id: C1 }); assert.equal(sw.status, 200, 'setup: switch to company');
  const c2 = await call('POST', '/api/companies', u1.token, { name_ar: 'شركة الإثبات ب', currency: 'EGP' }); assert.equal(c2.status, 201, 'setup: second company create');
  C2 = c2.body.id;
  assert.equal(C2.length, 36);
  setupDone = true;
});
test.after(async () => {
  try { if (appPool) await appPool.end(); } catch { /* best effort */ }
  try { if (pool) await pool.end(); } catch { /* best effort */ }
  try { await epg.stop(); } catch { /* best effort */ }
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(migDir, { recursive: true, force: true });
  if (!failed && setupDone) process.exitCode = 0;
});

// R1N-1 (control): the taint is real — a session-level 727273 lock taken
// on a pooled backend SURVIVES a healthy release, and the pool hands the
// same backend back on the next checkout. (Unlocked again at the end so
// this control leaves no taint for the later tests.)
test('R1N-1 control: session-level 727273 lock survives a healthy pool release', async () => {
  const pid = await taintOneBackend();
  const c = await appPool.connect();
  try {
    assert.equal((await c.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid, pid, 'max:1 pool reuses the same backend');
    assert.equal(await backendHasSessionLock(c), true, 'session lock still held after release');
  } finally { c.release(); }
  // Clean up the control taint so later tests start from a clean backend.
  const c2 = await appPool.connect();
  try {
    assert.equal((await c2.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid, pid, 'still the same backend');
    await c2.query(`SELECT pg_advisory_unlock(727273, $1)`, [TAINT_KEY]);
    assert.equal(await backendHasSessionLock(c2), false, 'control taint released');
  } finally { c2.release(); }
});

// R1N-2 (the proof): after tainting the one pooled backend, the NEXT
// session operations that consult the lock guard must succeed — a company
// switch (set_session_company) and a logout (revoke_session_by_hash).
// Without the cleanup both fail 403 on the tainted backend (42501 from
// the guard); with it the pool discards the tainted backend and a fresh
// one serves them. Ordinary tenant reads are NOT the victim here: they
// never consult the guard, and they succeed on a tainted backend —
// which is why the proof switches instead of listing projects.
test('R1N-2 proof: switch and logout succeed after a session-level 727273 taint', async () => {
  const taintedPid = await taintOneBackend();
  const sw1 = await call('POST', '/api/session/company', u1.token, { company_id: C2 });
  assert.equal(sw1.status, 200, `switch to C2 after taint must succeed (got ${sw1.status}: ${JSON.stringify(sw1.body)})`);
  assert.equal(sw1.body.active_company_id, C2);
  const sw2 = await call('POST', '/api/session/company', u1.token, { company_id: C1 });
  assert.equal(sw2.status, 200, `switch back to C1 after taint must succeed (got ${sw2.status}: ${JSON.stringify(sw2.body)})`);
  // Logout of a second token must succeed too (revoke_session_by_hash).
  const l = await call('POST', '/api/auth/login', undefined, { phone: '+200000000031', password: PW }); assert.equal(l.status, 200);
  const lo = await call('POST', '/api/auth/logout', l.body.token); assert.equal(lo.status, 200, `logout after taint must succeed (got ${lo.status}: ${JSON.stringify(lo.body)})`);
  assert.equal((await call('GET', '/api/me', l.body.token)).status, 401, 'logged-out token is rejected');
  // The backend now serving the pool is a FRESH one (different pid) and
  // holds no 727273 lock: the tainted backend was discarded, not reused.
  const c = await appPool.connect();
  try {
    const pid = (await c.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid;
    assert.notEqual(pid, taintedPid, 'serving backend pid differs from the tainted pid');
    assert.equal(await backendHasSessionLock(c), false, 'no 727273 lock on the serving backend');
  } finally { c.release(); }
});

// R1N-3 (no false positives): healthy backends are NOT discarded — two
// consecutive switches reuse the same backend, and no 727273 lock
// lingers on it after COMMIT (a legitimate xact lock is gone by then).
test('R1N-3 no false positive: healthy backends are reused, no lock lingers after COMMIT', async () => {
  const sw1 = await call('POST', '/api/session/company', u1.token, { company_id: C2 }); assert.equal(sw1.status, 200);
  const c = await appPool.connect();
  let pid1: number;
  try {
    pid1 = (await c.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid;
    assert.equal(await backendHasSessionLock(c), false, 'no 727273 lock after a normal switch');
  } finally { c.release(); }
  const sw2 = await call('POST', '/api/session/company', u1.token, { company_id: C1 }); assert.equal(sw2.status, 200);
  const c2 = await appPool.connect();
  try {
    assert.equal((await c2.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid, pid1, 'healthy backend reused, not discarded');
    assert.equal(await backendHasSessionLock(c2), false, 'still no 727273 lock');
  } finally { c2.release(); }
});

// R1N-4 (legitimate xact locks untouched): a tenant transaction that takes
// the REAL per-transaction 727273 xact lock (via lock_active_membership)
// still succeeds, and the xact lock does not trip the cleanup on the
// NEXT checkout — the probe only ever sees session-level locks, because
// xact locks are released at COMMIT. A switch right after the traffic
// proves the guarded path is still green too.
test('R1N-4 legitimate xact locks: repeated tenant traffic stays green after locks', async () => {
  for (let i = 0; i < 5; i++) {
    const r = await call('GET', '/api/projects', u1.token);
    assert.equal(r.status, 200, `tenant request ${i + 1} must succeed`);
  }
  const sw = await call('POST', '/api/session/company', u1.token, { company_id: C2 }); assert.equal(sw.status, 200, 'switch after tenant traffic must succeed');
  const swBack = await call('POST', '/api/session/company', u1.token, { company_id: C1 }); assert.equal(swBack.status, 200, 'switch back must succeed');
  const c = await appPool.connect();
  try { assert.equal(await backendHasSessionLock(c), false, 'no lingering 727273 lock after repeated tenant traffic'); }
  finally { c.release(); }
});

// R1N-5 (runTx probe on a guarded function): change-password revokes the
// user's OTHER sessions inside a serverTx transaction
// (revoke_other_sessions consults the guard). After a taint it must still
// succeed, and the new password must work. Runs LAST: it changes u1's
// password to NEW_PW.
const NEW_PW = 'test-password-456';
test('R1N-5 change-password (revoke_other_sessions) succeeds after a taint', async () => {
  const taintedPid = await taintOneBackend();
  const l = await call('POST', '/api/auth/login', undefined, { phone: '+200000000031', password: PW }); assert.equal(l.status, 200);
  const otherToken = l.body.token;
  const ch = await call('POST', '/api/auth/change-password', u1.token, { old_password: PW, new_password: NEW_PW });
  assert.equal(ch.status, 200, `change-password after taint must succeed (got ${ch.status}: ${JSON.stringify(ch.body)})`);
  assert.equal((await call('GET', '/api/me', otherToken)).status, 401, 'other session revoked by the password change');
  assert.equal((await call('GET', '/api/me', u1.token)).status, 200, 'current session survives the password change');
  const l2 = await call('POST', '/api/auth/login', undefined, { phone: '+200000000031', password: NEW_PW }); assert.equal(l2.status, 200, 'login with the new password works');
  const c = await appPool.connect();
  try {
    assert.notEqual((await c.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid, taintedPid, 'serving backend pid differs from the tainted pid');
    assert.equal(await backendHasSessionLock(c), false, 'no 727273 lock on the serving backend');
  } finally { c.release(); }
});
