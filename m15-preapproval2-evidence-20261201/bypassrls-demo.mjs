// bypassrls-demo.mjs — Proof 2 (REGENERATED 2026-12-01, ~22:00 EET)
// MOQAWEL PRO M1.5 pre-approval-#2 evidence: does the §M(c) cert:pay
// propagation in 0010_m15_core.sql depend on the migration role holding
// BYPASSRLS?
//
// Method (route iii): ephemeral embedded PostgreSQL 18.7 only. Two
// non-superuser LOGIN CREATEROLE owners — one NOBYPASSRLS, one BYPASSRLS —
// run the VERBATIM §M(c) INSERT (0010:2120-2123) against a minimal
// role_permissions table carrying the VERBATIM §E tenant policy
// (0010:1312-1314). verified_company_id() is stubbed to return NULL,
// reproducing the documented "NULL outside a session" behaviour
// (v4.2 §4.10). A superuser connection supplies ground truth.
//
// HARD CONTROLS: 0010 (or any migration) is NOT applied to any database
// here — only the two verbatim statements above are executed, on an
// ephemeral embedded instance whose data directory is deleted after the
// run. No Render, no Neon, no Preview, no secrets in output (passwords
// are random per run and never printed).
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

const WC = '/home/hatch/workspace/moqawel-redesign/moqawel-pro';
const require = createRequire(WC + '/package.json');
const { Client } = require('pg');
const { default: EmbeddedPostgres } = await import(
  WC + '/node_modules/embedded-postgres/dist/index.js'
);

const DATA_DIR = '/home/hatch/workspace/.tmp-pg-bypassrls2/pgdata';
const PORT = 54361;
const SUPER_PW = randomBytes(18).toString('hex');
const NO_PW = randomBytes(18).toString('hex');
const BY_PW = randomBytes(18).toString('hex');

let failures = 0;
const check = (label, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures += 1;
};

const client = (user, pw, db = 'postgres') =>
  new Client({ host: '127.0.0.1', port: PORT, user, password: pw, database: db });

// VERBATIM §M(c) propagation (0010_m15_core.sql:2120-2123).
const PROPAGATE_SQL = `INSERT INTO role_permissions(company_id, role_key, permission)
SELECT company_id, role_key, 'cert:pay' FROM role_permissions
WHERE permission = 'cert:approve'
ON CONFLICT DO NOTHING`;

// §L-style check, as seen by the running owner: every explicit
// cert:approve must have a matching cert:pay for the same company+role.
const L_CHECK_SQL = `SELECT NOT EXISTS (
  SELECT 1 FROM role_permissions a WHERE a.permission = 'cert:approve'
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions b
    WHERE b.company_id = a.company_id AND b.role_key = a.role_key
      AND b.permission = 'cert:pay'
  )
) AS ok`;

console.log('=== Proof 2 (regen): BYPASSRLS for the migration role ===');
console.log('run started: ' + new Date().toISOString());
console.log('embedded data dir: ' + DATA_DIR + ' (ephemeral, deleted after run)');
console.log('port: ' + PORT);

if (fs.existsSync(DATA_DIR)) fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
// initdb runs as the `postgres` system user and chmods the data dir itself,
// so the directory must be owned by postgres (a root-owned 777 dir fails).
execSync(`chown postgres:postgres ${DATA_DIR}`);

const epg = new EmbeddedPostgres({
  databaseDir: DATA_DIR, user: 'postgres', password: SUPER_PW, port: PORT, persistent: false,
});
try {
  await epg.initialise();
  await epg.start();
  const su = client('postgres', SUPER_PW);
  await su.connect();
  try {
    const ver = (await su.query('SELECT version()')).rows[0].version;
    console.log('server: ' + ver);
    check('PostgreSQL major version is 18', ver.includes('PostgreSQL 18.'));

    // --- two non-superuser LOGIN CREATEROLE owners -------------------------
    await su.query(`CREATE ROLE owner_nobypass LOGIN CREATEROLE NOBYPASSRLS PASSWORD '${NO_PW}'`);
    await su.query(`CREATE ROLE owner_bypass LOGIN CREATEROLE BYPASSRLS PASSWORD '${BY_PW}'`);
    const attrs = (await su.query(
      `SELECT rolname, rolsuper, rolcreaterole, rolbypassrls FROM pg_roles
        WHERE rolname LIKE 'owner_%' ORDER BY rolname`
    )).rows;
    for (const r of attrs) console.log(`role ${r.rolname}: super=${r.rolsuper} createrole=${r.rolcreaterole} bypassrls=${r.rolbypassrls}`);
    const nb = attrs.find((r) => r.rolname === 'owner_nobypass');
    const by = attrs.find((r) => r.rolname === 'owner_bypass');
    check('owner_nobypass is non-superuser, CREATEROLE, NOBYPASSRLS',
      nb && nb.rolsuper === false && nb.rolcreaterole === true && nb.rolbypassrls === false);
    check('owner_bypass is non-superuser, CREATEROLE, BYPASSRLS',
      by && by.rolsuper === false && by.rolcreaterole === true && by.rolbypassrls === true);

    // --- minimal schema: verbatim §E policy shape -------------------------
    await su.query(`CREATE TABLE role_permissions (
      company_id uuid NOT NULL, role_key text NOT NULL, permission text NOT NULL,
      PRIMARY KEY (company_id, role_key, permission))`);
    // Stub: NULL outside a session (v4.2 §4.10 documented behaviour).
    await su.query(`CREATE OR REPLACE FUNCTION public.verified_company_id()
      RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$`);
    await su.query('ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY');
    await su.query('ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY');
    // VERBATIM §E tenant policy (0010:1312-1314).
    await su.query(`CREATE POLICY role_permissions_tenant ON role_permissions
      USING (company_id = public.verified_company_id())
      WITH CHECK (company_id = public.verified_company_id())`);
    await su.query('GRANT SELECT, INSERT ON role_permissions TO owner_nobypass, owner_bypass');

    // --- seed 5 rows (superuser bypasses RLS): 3 explicit cert:approve ---
    const C1 = '11111111-1111-1111-1111-111111111111';
    const C2 = '22222222-2222-2222-2222-222222222222';
    await su.query(`INSERT INTO role_permissions VALUES
      ('${C1}', 'owner', 'cert:approve'),
      ('${C1}', 'admin', 'cert:approve'),
      ('${C2}', 'owner', 'cert:approve'),
      ('${C1}', 'owner', 'contracts:view'),
      ('${C2}', 'admin', 'expenses:create')`);
    const seedCount = Number((await su.query('SELECT count(*) AS n FROM role_permissions')).rows[0].n);
    console.log('seeded rows (superuser ground truth): ' + seedCount);
    check('seed is 5 rows incl. 3 explicit cert:approve source rows', seedCount === 5);
    check('seed has 0 cert:pay rows',
      Number((await su.query(`SELECT count(*) AS n FROM role_permissions WHERE permission = 'cert:pay'`)).rows[0].n) === 0);
  } finally {
    await su.end();
  }

  const runAs = async (user, pw, label) => {
    const c = client(user, pw);
    await c.connect();
    try {
      const res = await c.query(PROPAGATE_SQL);
      console.log(`[${label}] §M(c) INSERT rowCount: ${res.rowCount}`);
      const lOk = (await c.query(L_CHECK_SQL)).rows[0].ok;
      console.log(`[${label}] §L-style check (approve => pay, as seen by owner): ${lOk}`);
      const vis = (await c.query(
        `SELECT count(*) FILTER (WHERE permission = 'cert:pay') AS pay,
                count(*) AS total FROM role_permissions`
      )).rows[0];
      console.log(`[${label}] owner-visible cert:pay/total: ${vis.pay}/${vis.total}`);
      return { inserted: res.rowCount, lOk, pay: Number(vis.pay), total: Number(vis.total) };
    } finally {
      await c.end();
    }
  };
  const groundTruth = async () => {
    const c = client('postgres', SUPER_PW);
    await c.connect();
    try {
      return Number((await c.query('SELECT count(*) AS n FROM role_permissions')).rows[0].n);
    } finally {
      await c.end();
    }
  };

  // --- NOBYPASSRLS owner first ---------------------------------------------
  console.log('--- NOBYPASSRLS owner (owner_nobypass) ---');
  const rNo = await runAs('owner_nobypass', NO_PW, 'NOBYPASSRLS');
  check('NOBYPASSRLS owner inserts 0 rows', rNo.inserted === 0);
  check('NOBYPASSRLS §L check passes (vacuously)', rNo.lOk === true);
  check('NOBYPASSRLS owner sees 0/0 (cert:pay/total)', rNo.pay === 0 && rNo.total === 0);
  const gtAfterNo = await groundTruth();
  console.log('superuser ground truth after NOBYPASSRLS run: ' + gtAfterNo + ' rows');
  check('ground truth still 5 rows after NOBYPASSRLS run', gtAfterNo === 5);

  // --- BYPASSRLS owner second ----------------------------------------------
  console.log('--- BYPASSRLS owner (owner_bypass) ---');
  const rBy = await runAs('owner_bypass', BY_PW, 'BYPASSRLS');
  check('BYPASSRLS owner inserts 3 rows', rBy.inserted === 3);
  check('BYPASSRLS §L check passes (substantively)', rBy.lOk === true);
  check('BYPASSRLS owner sees 3/8 (cert:pay/total)', rBy.pay === 3 && rBy.total === 8);
  const gtAfterBy = await groundTruth();
  console.log('superuser ground truth after BYPASSRLS run: ' + gtAfterBy + ' rows');
  check('ground truth is 8 rows after BYPASSRLS run', gtAfterBy === 8);

  console.log('=== SUMMARY ===');
  console.log(`NOBYPASSRLS owner: inserted ${rNo.inserted}, §L=${rNo.lOk}, visible ${rNo.pay}/${rNo.total}`);
  console.log(`BYPASSRLS owner:   inserted ${rBy.inserted}, §L=${rBy.lOk}, visible ${rBy.pay}/${rBy.total}`);
  console.log(`superuser ground truth: 5 rows before propagation, 8 rows after`);
  console.log(failures === 0
    ? 'RESULT: 0-vs-3 outcome REPRODUCED — §M(c) propagation succeeds only with BYPASSRLS.'
    : `RESULT: ${failures} check(s) FAILED — outcome differs from the previous run.`);
} finally {
  await epg.stop();
  console.log('embedded postgres stopped');
}
console.log('run finished: ' + new Date().toISOString());
process.exitCode = failures === 0 ? 0 : 1;
