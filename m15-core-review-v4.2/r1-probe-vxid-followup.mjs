// Follow-up probe: what is virtualtransaction for a session-level advisory
// lock, seen from a LATER transaction on the same backend?
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const port = Number(process.env.MQ_R1_PROBE_PORT ?? 54375);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-r1probe2-pg-'));
const epg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port, persistent: false, createPostgresUser: typeof process.getuid === 'function' && process.getuid() === 0 });
await epg.initialise(); await epg.start();
const owner = new pg.Client({ connectionString: `postgres://postgres:pw@127.0.0.1:${port}/postgres` });
await owner.connect();
await owner.query(`CREATE ROLE mq_server LOGIN PASSWORD 'mq-server-pw' NOSUPERUSER NOBYPASSRLS`);
const srv = new pg.Client({ connectionString: `postgres://mq_server:mq-server-pw@127.0.0.1:${port}/postgres` });
await srv.connect();
// Take a SESSION-level advisory lock in an autocommit statement.
await srv.query(`SELECT pg_advisory_lock(727273, 555)`);
const show = async (label) => {
  const r = await srv.query(`SELECT l.virtualtransaction AS lock_vtx, (SELECT virtualxid FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='virtualxid' AND granted) AS cur_vxid, l.granted FROM pg_locks l WHERE l.pid=pg_backend_pid() AND l.locktype='advisory' AND l.classid=727273 AND l.objid=555`);
  console.log(label, JSON.stringify(r.rows));
};
await show('Q1 autocommit, right after taking session lock:');
await srv.query('BEGIN');
await show('Q2 inside a NEW explicit txn:');
await srv.query('COMMIT');
await srv.query('BEGIN');
await srv.query(`SELECT pg_advisory_xact_lock(727273, 556)`);
await show('Q3 inside a new txn that also holds an XACT lock (objid 556):');
const r3 = await srv.query(`SELECT locktype, classid, objid, virtualtransaction, (SELECT virtualxid FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='virtualxid' AND granted) AS cur_vxid FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND classid=727273 ORDER BY objid`);
console.log('Q3 all class-727273 advisory rows:', JSON.stringify(r3.rows));
await srv.query('COMMIT');
await srv.query(`SELECT pg_advisory_unlock(727273, 555)`);
await srv.end(); await owner.end();
await epg.stop();
fs.rmSync(dir, { recursive: true, force: true });
console.log('DONE');
