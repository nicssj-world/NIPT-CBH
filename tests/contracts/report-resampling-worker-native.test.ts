import {it,expect} from 'vitest';
import {Client} from 'pg';
import {randomBytes} from 'node:crypto';
import {readFile,mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {migrate} from '../../tools/migrate';
import {assertSyntheticDatabase,type Queryable} from '../../packages/db/connection';
import {FileStore} from '../../packages/storage';
import {tx} from '../helpers/lab';
import {task3Fixture} from '../helpers/task3';
import {orderRedraw} from '../../packages/lab/intake';

// Production 2026-12-11 (26B261120182R): issuing the report of a Re-Sampling (R) round failed in the Worker with WORKER_ROUND2_PROHIBITED.
// On QC5 of a HALOS result the Worker (worker_rw) re-set specimen_round.analysis_started, which finalizeSheet had already set; the database
// forbids the Worker any UPDATE of a round >= 2, even one that changes nothing. The statement now runs only while the flag is still false.
const OLD="UPDATE specimen_round SET analysis_started=true WHERE id=$1";
const NEW="UPDATE specimen_round SET analysis_started=true WHERE id=$1 AND NOT analysis_started";
it('the Worker QC5 path sets analysis_started only while it is false (both HALOS and bench paths)',async()=>{
 const src=await readFile('packages/results/service.ts','utf8');
 expect(src.split(`'${NEW}'`).length-1).toBe(2);
 expect(src).not.toContain(`'${OLD}',`);
});
// Real PostgreSQL: NIPT_TEST_DATABASE_URL, or the isolated development database under npm run dev:test (NIPT_DEV=1).
const NATIVE_URL=process.env.NIPT_TEST_DATABASE_URL??(process.env.NIPT_DEV==='1'?process.env.DATABASE_URL:undefined);
// The fixture reads the owner master workbook from .local (not in Git); a clean build worktree (deploy gate) skips with a visible reason.
const hasMaster=existsSync(path.resolve('.local/lab-owner-evidence/lab-combined-master.xlsx'));
it.skipIf(!NATIVE_URL||!hasMaster)('worker_rw: re-setting analysis_started on a round 2 is refused; the guarded statement passes',async()=>{
 const shared=NATIVE_URL!;assertSyntheticDatabase(shared);
 const name='nipt_synthetic_dev_rround_'+randomBytes(4).toString('hex'),server=new URL(shared);server.pathname='/postgres';
 const admin=new Client({connectionString:server.toString()});await admin.connect();await admin.query('CREATE DATABASE '+name);
 const url=new URL(shared);url.pathname='/'+name;assertSyntheticDatabase(url.toString());
 const owner=new Client({connectionString:url.toString()});await owner.connect();let worker:Client|null=null;
 const base=await mkdtemp(path.join(os.tmpdir(),'nipt-rround-native-')),store=new FileStore(path.join(base,'files'));
 try{
  await migrate(owner);await owner.query(await readFile('packages/db/roles.sql','utf8'));await owner.query(await readFile('packages/p6/grants.sql','utf8'));
  const o=owner as unknown as Queryable,lookupKey=randomBytes(32),root=path.join(base,'simulator');
  await mkdir(path.join(root,'inbound'),{recursive:true});await writeFile(path.join(root,'.nipt-synthetic-root'),'NIPT_SYNTHETIC_ONLY_V1');
  const f=await task3Fixture(undefined,{db:o,root,store,lookupKey,deps:{store,lookupKey,root},close:async()=>{}} as never,{worksheetMeasurements:false});
  const [a]=f.cases;
  // Round 1 went through a finalized sheet: analysis_started is already true.
  expect((await owner.query<{s:boolean}>('SELECT analysis_started s FROM specimen_round WHERE id=$1',[a.roundId])).rows[0].s).toBe(true);
  const r2=(await tx(o,t=>orderRedraw(t,f.u.staff,{caseId:a.caseId,reasonCode:'QC_SAMPLE_FAILED',note:'SYNTHETIC re-sampling for the worker guard'}))).newRoundId;
  await owner.query('UPDATE specimen_round SET analysis_started=true WHERE id=$1',[r2]);// as finalizeSheet (web) leaves a batched R round
  worker=new Client({connectionString:url.toString()});await worker.connect();await worker.query('SET ROLE worker_rw');
  await expect(worker.query(OLD,[r2])).rejects.toThrow('WORKER_ROUND2_PROHIBITED');
  expect((await worker.query(NEW,[r2])).rowCount).toBe(0);
  expect((await worker.query(NEW,[a.roundId])).rowCount).toBe(0);
 }finally{await worker?.end().catch(()=>undefined);await owner.end().catch(()=>undefined);await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(()=>undefined);await admin.end();await rm(base,{recursive:true,force:true});}
},600_000);
