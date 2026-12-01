// R1 root-fix probes — PostgreSQL 18.7 via embedded-postgres (repo node_modules).
// Standalone: node probe-r1.mjs  (run from the repo root, umask 022,
// TMPDIR=<workspace scratch>). Every probe prints its verdict; nothing here
// touches any persistent database. Log is stdout (redirect to a file).
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const port = Number(process.env.MQ_R1_PROBE_PORT ?? 54371);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-r1probe-pg-'));
const epg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port, persistent: false, createPostgresUser: typeof process.getuid === 'function' && process.getuid() === 0 });
const mainUrl = `postgres://postgres:pw@127.0.0.1:${port}/postgres`;
const srvUrl = `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres`;
const appUrl = `postgres://mq_app:mq-app-pw@127.0.0.1:${port}/postgres`;
const ownUrl = `postgres://towner2:towner2-pw@127.0.0.1:${port}/postgres`;
let pass = 0, fail = 0;
function verdict(name, ok, detail = '') { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); ok ? pass++ : fail++; }
async function q(c, sql, params = []) { return (await c.query(sql, params)).rows; }
async function errCode(c, sql, params = []) { try { await c.query(sql, params); return null; } catch (e) { return e.code; } }
// Does THIS backend currently hold a class-727273 advisory lock (either
// level)? This is EXACTLY the guard's check: locktype advisory,
// pid=self, granted, classid=727273 — NO virtualtransaction filter, because
// the P12 follow-up probe proved virtualtransaction tracks the CURRENT vxid
// for session-level locks too, so no vxid filter can discriminate the two
// levels. A session-level class-727273 lock is therefore (fail-closed)
// seen as locked: it can only cause a refusal, never a bypass, and no
// legitimate code takes one (M4/M5 use class keys 727271/727272).
async function advHeld(c) {
  const r = await q(c, `SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted AND classid=727273`);
  return r[0].n;
}
async function advHeldVxid(c) {
  const r = await q(c, `SELECT count(*)::int n FROM pg_locks l WHERE l.locktype='advisory' AND l.pid=pg_backend_pid() AND l.granted AND l.classid=727273 AND l.virtualtransaction = (SELECT virtualxid FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='virtualxid' AND granted)`);
  return r[0].n;
}
async function newClient(url) { const c = new pg.Client({ connectionString: url }); await c.connect(); return c; }

await epg.initialise(); await epg.start();
const owner = await newClient(mainUrl);
await owner.query(`CREATE ROLE mq_server LOGIN PASSWORD 'mq-server-pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
await owner.query(`CREATE ROLE mq_app LOGIN PASSWORD 'mq-app-pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
await owner.query(`CREATE ROLE towner2 LOGIN PASSWORD 'towner2-pw' NOSUPERUSER NOCREATEDB CREATEROLE NOBYPASSRLS`);
await owner.query(`GRANT mq_app TO mq_server`); // as 0009 does in the real schema
await owner.query(`SELECT version()`).then(r => console.log('PG:', r.rows[0].version.split(' ').slice(0, 3).join(' ')));
const srv = await newClient(srvUrl);

// ---- P01: advisory xact lock survives DISCARD TEMP -------------------------
{
  const c = srv;
  await c.query('BEGIN');
  await c.query(`SELECT pg_advisory_xact_lock(727273, 4242)`);
  verdict('P01a lock visible in pg_locks after take', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  await c.query('DISCARD TEMP');
  verdict('P01b DISCARD TEMP succeeds in-txn', true);
  verdict('P01c advisory xact lock SURVIVES DISCARD TEMP', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  verdict('P01d vxid-filtered check also sees it', (await advHeldVxid(c)) === 1, `n=${await advHeldVxid(c)}`);
  await c.query('COMMIT');
  await c.query('BEGIN');
  verdict('P01e lock gone after COMMIT', (await advHeld(c)) === 0);
  await c.query('ROLLBACK');
}

// ---- P02: DISCARD ALL -------------------------------------------------------
{
  const c = srv;
  await c.query('BEGIN');
  await c.query(`SELECT pg_advisory_xact_lock(727273, 4242)`);
  await c.query('SAVEPOINT sp');
  const code = await errCode(c, 'DISCARD ALL');
  verdict('P02a DISCARD ALL fails 25001 in-txn', code === '25001', `code=${code}`);
  await c.query('ROLLBACK TO sp');
  verdict('P02b advisory lock survives failed DISCARD ALL', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  await c.query('COMMIT');
}

// ---- P03/P04: RESET ALL, SET ROLE / RESET ROLE ------------------------------
{
  const c = srv;
  await c.query('BEGIN');
  await c.query(`SELECT pg_advisory_xact_lock(727273, 4242)`);
  await c.query('RESET ALL');
  verdict('P03 advisory lock survives RESET ALL', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  await c.query('SET ROLE mq_app');
  verdict('P04a advisory lock survives SET ROLE mq_app', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  await c.query('RESET ROLE');
  verdict('P04b advisory lock survives RESET ROLE', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  await c.query('COMMIT');
}

// ---- P05/P06: pg_advisory_unlock_all / pg_advisory_unlock -------------------
{
  const c = srv;
  await c.query('BEGIN');
  await c.query(`SELECT pg_advisory_xact_lock(727273, 4242)`);
  await c.query(`SELECT pg_advisory_unlock_all()`);
  verdict('P05 advisory xact lock survives pg_advisory_unlock_all()', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  await c.query(`SELECT pg_advisory_unlock(727273, 4242)`);
  verdict('P06 advisory xact lock survives pg_advisory_unlock(key)', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  await c.query('COMMIT');
}

// ---- P07/P08: savepoint rollback -------------------------------------------
{
  const c = srv;
  await c.query('BEGIN');
  await c.query('SAVEPOINT pre');
  await c.query(`SELECT pg_advisory_xact_lock(727273, 4242)`);
  verdict('P07a lock held before ROLLBACK TO pre', (await advHeld(c)) === 1);
  await c.query('ROLLBACK TO pre');
  const n7 = await advHeld(c);
  verdict('P07b ROLLBACK TO pre-lock savepoint RELEASES the xact advisory lock', n7 === 0, `n=${n7}`);
  await c.query('COMMIT');
  await c.query('BEGIN');
  await c.query(`SELECT pg_advisory_xact_lock(727273, 4242)`);
  await c.query('SAVEPOINT post');
  await c.query('ROLLBACK TO post');
  verdict('P08 ROLLBACK TO post-lock savepoint KEEPS the lock', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  await c.query('COMMIT');
}

// ---- P09: ROLLBACK releases --------------------------------------------------
{
  const c = srv;
  await c.query('BEGIN');
  await c.query(`SELECT pg_advisory_xact_lock(727273, 4242)`);
  await c.query('ROLLBACK');
  await c.query('BEGIN');
  verdict('P09 lock gone after ROLLBACK', (await advHeld(c)) === 0);
  await c.query('COMMIT');
}

// ---- P10: fixed key blocks cross-backend; per-hash key does not -------------
{
  const a = await newClient(srvUrl); const b = await newClient(srvUrl);
  try {
    await a.query('BEGIN'); await a.query(`SELECT pg_advisory_xact_lock(727273, 1)`);
    await b.query('BEGIN');
    const trySame = (await q(b, `SELECT pg_try_advisory_xact_lock(727273, 1) t`))[0].t;
    verdict('P10a same fixed key: second backend try_lock = false (would block)', trySame === false, `t=${trySame}`);
    const tryDiff = (await q(b, `SELECT pg_try_advisory_xact_lock(727273, 999) t`))[0].t;
    verdict('P10b different key: second backend try_lock = true (no block)', tryDiff === true, `t=${tryDiff}`);
    await b.query('COMMIT'); await a.query('COMMIT');
  } finally { await a.end(); await b.end(); }
}

// ---- P19: per-xid advisory key — concurrent txns never block each other -----
{
  const a = await newClient(srvUrl); const b = await newClient(srvUrl);
  try {
    await a.query('BEGIN'); await b.query('BEGIN');
    const ka = (await q(a, `SELECT pg_try_advisory_xact_lock(727273, hashtext('m15:lock:' || pg_current_xact_id()::text)) t`))[0].t;
    verdict('P19a first txn takes its per-xid advisory lock', ka === true, `t=${ka}`);
    const kb = (await q(b, `SELECT pg_try_advisory_xact_lock(727273, hashtext('m15:lock:' || pg_current_xact_id()::text)) t`))[0].t;
    verdict('P19b second concurrent txn takes its own per-xid lock (no blocking)', kb === true, `t=${kb}`);
    const ka2 = (await q(a, `SELECT pg_try_advisory_xact_lock(727273, hashtext('m15:lock:' || pg_current_xact_id()::text)) t`))[0].t;
    verdict('P19c same txn re-taking its per-xid lock succeeds (double lock idempotent)', ka2 === true, `t=${ka2}`);
    verdict('P19d guard-style check sees the lock on both backends', (await advHeld(a)) === 1 && (await advHeld(b)) === 1, `a=${await advHeld(a)} b=${await advHeld(b)}`);
    await a.query('COMMIT'); await b.query('COMMIT');
  } finally { await a.end(); await b.end(); }
}

// ---- P11: pg_locks visibility for a non-superuser ---------------------------
{
  const a = await newClient(srvUrl); const b = await newClient(srvUrl);
  try {
    await a.query('BEGIN'); await a.query(`SELECT pg_advisory_xact_lock(727273, 777)`);
    const own = await q(a, `SELECT locktype, classid, objid, mode, granted, virtualtransaction IS NOT NULL AS vtx_set FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=727273`);
    verdict('P11a mq_server sees its OWN advisory xact lock row in pg_locks', own.length === 1, JSON.stringify(own));
    const other = await q(b, `SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND classid=727273 AND objid=777`);
    verdict('P11b another mq_server backend ALSO sees the row (no per-backend hiding)', other[0].n === 1, `n=${other[0].n}`);
    await a.query('COMMIT');
  } finally { await a.end(); await b.end(); }
}

// ---- P12: session-level advisory lock row shape ------------------------------
// CORRECTION (probe result, PG 18.7): a session-level advisory lock ALSO
// carries virtualtransaction = the vxid of the transaction that acquired
// it — it is NOT NULL. So `virtualtransaction IS NOT NULL` does NOT
// distinguish xact locks from session-level locks. The correct
// discriminator is equality with the CURRENT vxid (advHeldVxid): a
// session-level lock acquired in an earlier transaction has a stale vxid
// and is ignored; one acquired in the current transaction is (fail-closed)
// seen — it can only cause a refusal in the attacker's own transaction,
// never a bypass.
{
  const c = srv;
  await c.query(`SELECT pg_advisory_lock(727273, 555)`);
  const rows = await q(c, `SELECT locktype, classid, objid, mode, granted, virtualtransaction FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=727273 AND objid=555`);
  verdict('P12a session-level advisory lock visible in pg_locks', rows.length === 1, JSON.stringify(rows));
  verdict('P12b session-level lock virtualtransaction is the ACQUIRING txn vxid, NOT NULL (IS NOT NULL does not discriminate)', rows.length === 1 && rows[0].virtualtransaction !== null, rows.length ? `vtx=${rows[0].virtualtransaction}` : 'no row');
  verdict('P12c classid-only check SEES a session-level lock from a previous txn (fail-closed false positive: refusal only, never a bypass)', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  await c.query(`SELECT pg_advisory_unlock(727273, 555)`);
  // Same-transaction case: session-level lock taken inside the current txn
  // IS seen by the vxid check (fail-closed only — a refusal, never a bypass).
  await c.query('BEGIN');
  await c.query(`SELECT pg_advisory_lock(727273, 556)`);
  verdict('P12d session-level lock taken in the CURRENT txn is seen by the classid-only check (fail-closed, own txn only)', (await advHeld(c)) === 1, `n=${await advHeld(c)}`);
  await c.query(`SELECT pg_advisory_unlock(727273, 556)`);
  await c.query('COMMIT');
}

// ---- P13: current vxid retrieval ---------------------------------------------
{
  const c = srv;
  await c.query('BEGIN');
  const v = await q(c, `SELECT virtualxid FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='virtualxid' AND granted`);
  verdict('P13 virtualxid lock row yields the current vxid', v.length === 1 && /^\d+\/\d+$/.test(v[0].virtualxid), JSON.stringify(v));
  await c.query('COMMIT');
}

// ---- P14: DEFINER fn owned by a NON-superuser sees pg_locks ------------------
{
  await owner.query(`CREATE OR REPLACE FUNCTION public.r1_probe_lock_and_check() RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$ BEGIN PERFORM pg_advisory_xact_lock(727273, 31337); RETURN EXISTS (SELECT 1 FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted AND classid=727273 AND virtualtransaction IS NOT NULL); END $$`);
  await owner.query(`ALTER FUNCTION public.r1_probe_lock_and_check() OWNER TO towner2`);
  await owner.query(`GRANT EXECUTE ON FUNCTION public.r1_probe_lock_and_check() TO mq_server`);
  const c = srv;
  await c.query('BEGIN');
  const r = (await q(c, `SELECT public.r1_probe_lock_and_check() v`))[0].v;
  verdict('P14 DEFINER fn owned by NOSUPERUSER towner2 takes the xact lock AND sees it in pg_locks', r === true, `v=${r}`);
  const n = await advHeld(c);
  verdict('P14b the lock taken inside the DEFINER fn persists in the caller txn', n === 1, `n=${n}`);
  await c.query('COMMIT');
  await owner.query(`DROP FUNCTION public.r1_probe_lock_and_check()`);
}

// ---- P15: permanent registry table -------------------------------------------
// HEADLINE RESULT: candidate (b) AS SPECIFIED IS IMPOSSIBLE in PostgreSQL —
// ON COMMIT DELETE ROWS is temp-table-only. The block below proves that
// first (P15a), then proves the privilege properties a permanent table
// WOULD have had (P15b–h, all 42501 / DISCARD-proof), and the stale-row
// cost that kills the no-reaper variant (P15i: rows survive COMMIT).
{
  const codeOC = await errCode(owner, `CREATE TABLE public.m15_probe_registry (xid xid8 NOT NULL PRIMARY KEY, session_hash text NOT NULL, locked_at timestamptz NOT NULL DEFAULT statement_timestamp()) ON COMMIT DELETE ROWS`);
  verdict('P15a ON COMMIT DELETE ROWS on a PERMANENT table fails (candidate (b) as specified is impossible in PG)', codeOC !== null, `code=${codeOC}`);
  await owner.query(`CREATE TABLE public.m15_probe_registry (xid xid8 NOT NULL PRIMARY KEY, session_hash text NOT NULL, locked_at timestamptz NOT NULL DEFAULT statement_timestamp())`);
  await owner.query(`CREATE OR REPLACE FUNCTION public.r1_probe_reg_insert(p_hash text) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$ BEGIN EXECUTE 'INSERT INTO public.m15_probe_registry(xid, session_hash) VALUES (pg_current_xact_id(), $1) ON CONFLICT (xid) DO NOTHING' USING p_hash; END $$`);
  await owner.query(`CREATE OR REPLACE FUNCTION public.r1_probe_reg_has() RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$ DECLARE v boolean; BEGIN EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.m15_probe_registry WHERE xid = pg_current_xact_id())' INTO v; RETURN v; END $$`);
  await owner.query(`GRANT EXECUTE ON FUNCTION public.r1_probe_reg_insert(text) TO mq_server`);
  await owner.query(`GRANT EXECUTE ON FUNCTION public.r1_probe_reg_has() TO mq_server`);
  const c = srv;
  await c.query('BEGIN');
  await c.query(`SELECT public.r1_probe_reg_insert('h1')`);
  verdict('P15a2 DEFINER insert writes the permanent-registry row for this xid', (await q(c, `SELECT public.r1_probe_reg_has() v`))[0].v === true);
  for (const [name, sql] of [
    ['SELECT', `SELECT * FROM public.m15_probe_registry`],
    ['INSERT', `INSERT INTO public.m15_probe_registry(xid, session_hash) VALUES (pg_current_xact_id(), 'evil')`],
    ['DELETE', `DELETE FROM public.m15_probe_registry`],
    ['DROP', `DROP TABLE public.m15_probe_registry`],
    ['TRUNCATE', `TRUNCATE public.m15_probe_registry`],
    ['LOCK TABLE', `LOCK TABLE public.m15_probe_registry IN ACCESS EXCLUSIVE MODE`],
  ]) {
    await c.query('SAVEPOINT sp');
    const code = await errCode(c, sql);
    await c.query('ROLLBACK TO sp');
    verdict(`P15-${name} mq_server ${name} on permanent registry fails 42501`, code === '42501', `code=${code}`);
  }
  await c.query('DISCARD TEMP');
  verdict('P15h DISCARD TEMP cannot touch the permanent registry (row intact)', (await q(c, `SELECT public.r1_probe_reg_has() v`))[0].v === true);
  await c.query('COMMIT');
  const stale = (await q(owner, `SELECT count(*)::int n FROM public.m15_probe_registry`))[0].n;
  verdict('P15i WITHOUT ON COMMIT, the row SURVIVES commit (stale rows accumulate: a reaper would be required)', stale === 1, `n=${stale}`);
  // Concurrent transactions: different xids, no blocking.
  const c2 = await newClient(srvUrl);
  try {
    await c.query('BEGIN'); await c2.query('BEGIN');
    await c.query(`SELECT public.r1_probe_reg_insert('ha')`);
    await c2.query(`SELECT public.r1_probe_reg_insert('hb')`);
    verdict('P15j concurrent txns insert different-xid rows without blocking', (await q(c, `SELECT public.r1_probe_reg_has() v`))[0].v === true && (await q(c2, `SELECT public.r1_probe_reg_has() v`))[0].v === true);
    await c.query('COMMIT'); await c2.query('COMMIT');
  } finally { await c2.end(); }
  await owner.query(`DROP FUNCTION public.r1_probe_reg_insert(text)`);
  await owner.query(`DROP FUNCTION public.r1_probe_reg_has()`);
  await owner.query(`DROP TABLE public.m15_probe_registry`);
}

// ---- P15k: stale-xid liveness is visible in pg_locks (reaper predicate exists) --
// A live transaction holds an exclusive lock on its own xid
// (locktype='transactionid'); a committed one does not. Recorded as
// evidence only: the reaper variant is NOT built (fail-open risk if the
// liveness check is ever wrong + a background process the design forbids).
{
  const c = srv;
  await c.query('BEGIN');
  const liveXid = (await q(c, `SELECT pg_current_xact_id()::text x`))[0].x;
  const liveRow = (await q(c, `SELECT count(*)::int n FROM pg_locks WHERE locktype='transactionid' AND transactionid::text = $1 AND pid=pg_backend_pid() AND granted`, [liveXid]))[0].n;
  verdict('P15k-a a live txn holds a transactionid lock on its own xid', liveRow === 1, `n=${liveRow}`);
  await c.query('COMMIT');
  const deadRow = (await q(owner, `SELECT count(*)::int n FROM pg_locks WHERE locktype='transactionid' AND transactionid::text = $1`, [liveXid]))[0].n;
  verdict('P15k-b after COMMIT no transactionid lock remains for that xid', deadRow === 0, `n=${deadRow}`);
}


// ---- P16: mq_server cannot CREATE a permanent table in public (no squat) -----
{
  const c = srv;
  const hasCreate = (await q(owner, `SELECT has_schema_privilege('mq_server', 'public', 'CREATE') h`))[0].h;
  verdict('P16a mq_server has NO CREATE on schema public', hasCreate === false, `h=${hasCreate}`);
  const code = await errCode(c, `CREATE TABLE public.m15_squat (x int)`);
  verdict('P16b mq_server CREATE TABLE in public fails 42501', code === '42501', `code=${code}`);
}

// ---- P17: row-lock (session pin) visibility in pg_locks -----------------------
{
  await owner.query(`CREATE TABLE public.r1_probe_t (id int PRIMARY KEY, v text)`);
  await owner.query(`INSERT INTO public.r1_probe_t VALUES (1, 'a')`);
  await owner.query(`GRANT SELECT, UPDATE ON public.r1_probe_t TO mq_server`);
  const c = srv;
  await c.query('BEGIN');
  await c.query(`SELECT * FROM public.r1_probe_t WHERE id=1 FOR SHARE`);
  const rows = await q(c, `SELECT locktype, mode, granted, virtualtransaction FROM pg_locks WHERE pid=pg_backend_pid() AND locktype = 'tuple' AND granted`);
  const txRow = await q(c, `SELECT locktype FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='transactionid' AND granted`);
  console.log('P17 pg_locks tuple rows after FOR SHARE:', JSON.stringify(rows), '| transactionid rows (every txn holds one):', JSON.stringify(txRow));
  verdict('P17 no granted TUPLE row appears in pg_locks after FOR SHARE (the session-row pin leaves no per-row signal; re-derive-from-row is impossible without blocking)', rows.length === 0, `tuple-rows=${rows.length}`);
  await c.query('COMMIT');
  await owner.query(`DROP TABLE public.r1_probe_t`);
}

// ---- P18: DISCARD TEMP vs the temp registry (re-prove v4.1 T56 baseline) ------
{
  const c = srv;
  await c.query('BEGIN');
  await c.query(`CREATE TEMP TABLE pg_temp.m15_locked_txn (xid xid8 NOT NULL PRIMARY KEY, session_hash text NOT NULL, locked_at timestamptz NOT NULL DEFAULT statement_timestamp()) ON COMMIT DELETE ROWS`);
  await c.query(`INSERT INTO pg_temp.m15_locked_txn(xid, session_hash) VALUES (pg_current_xact_id(), 'h')`);
  await c.query('DISCARD TEMP');
  const gone = (await q(c, `SELECT to_regclass('pg_temp.m15_locked_txn') r`))[0].r;
  verdict('P18 DISCARD TEMP drops the temp registry (v4.1 residual re-proved)', gone === null, `r=${gone}`);
  await c.query('COMMIT');
}

await srv.end(); await owner.end();
await epg.stop();
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nPROBE SUMMARY: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
