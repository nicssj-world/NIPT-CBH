import {describe,it,expect,beforeEach,afterEach} from 'vitest';
import {resultFixture,receivedCase,type ResultFixture} from '../helpers/results';
import {randomBytes,randomUUID} from 'node:crypto';
import {setPendingPolicy} from '../helpers/lab';
import {registerEqaCase} from '../../packages/eqa/service';
import * as batch from '../../packages/lab/batch';
import {labWorklist,labWorklistPage} from '../../packages/lab/worklist';
import {listP2Cases,getCase} from '../../packages/p2/service';
import {markOutLab,cancelOutLab} from '../../packages/lab/out-lab';

// Owner 2026-12-23 "ส่ง OUT LAB": a received sample sent to an outside lab leaves the lab task list; its PDF later links by HN only.
let f:ResultFixture;
beforeEach(async()=>{f=await resultFixture();await setPendingPolicy(f.db,f.u,'PROCEED_SYNTHETIC_LABELLED');});
afterEach(async()=>{await f.close();});
const stateOf=async(id:string)=>(await f.db.query<{state:string}>('SELECT state FROM analytical_attempt WHERE id=$1',[id])).rows[0].state;
const events=async(id:string,type:string)=>(await f.db.query<{n:number}>('SELECT count(*)::int n FROM attempt_event WHERE attempt_id=$1 AND event_type=$2',[id,type])).rows[0].n;
// An EQA sample registered the way the EQA page does it (tests/helpers/task3.ts). The EQA refusal is decided before the state.
const eqaReceived=async()=>{
 const r=await f.run(t=>registerEqaCase(t,f.u.staff,{ln:'99000'+String(Date.now()).slice(-5),unitId:f.u.unit,idempotencyKey:'outlab_eqa_'+randomUUID().replaceAll('-',''),organizer:'GenQA/EMQN',programYear:2026,sampleRef:'99001'+String(Date.now()).slice(-5),surname:'SYNTHETICEQA',firstName:'SAMPLE',dob:'1990-01-01',gaWeeks:17,gaDays:6,collectionDate:'2026-10-20',pregnancy:'Singleton'},randomBytes(32),{store:f.store})) as {caseId:string};
 const a=(await f.db.query<{id:string;round_id:string}>('SELECT id,round_id FROM analytical_attempt WHERE case_id=$1',[r.caseId])).rows[0];
 return {caseId:r.caseId,attemptId:a.id};
};
const listed=async(id:string)=>(await f.run(t=>labWorklist(t,f.u.staff))).attempts.some(a=>a.attemptId===id);

describe('ส่ง OUT LAB mark and cancel',()=>{
 it('marks two received samples in one call and both leave the task list',async()=>{
  const a=await receivedCase(f),b=await receivedCase(f);
  expect(await listed(a.attemptId)).toBe(true);
  const r=await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId,b.attemptId]}));
  expect(r.items).toEqual([{attemptId:a.attemptId,outcome:'MARKED'},{attemptId:b.attemptId,outcome:'MARKED'}]);
  for(const x of [a,b]){expect(await stateOf(x.attemptId)).toBe('SentOutLab');expect(await events(x.attemptId,'OUT_LAB_SET')).toBe(1);expect(await listed(x.attemptId)).toBe(false);}
 });
 it('refuses per row and marks the rest',async()=>{
  const ok=await receivedCase(f),inBatch=await receivedCase(f),eqa=await eqaReceived();
  const b=await f.run(t=>batch.createBatch(t,f.u.staff));
  await f.run(t=>batch.assignToBatch(t,f.u.staff,{batchId:b.batchId,expectedVersion:0,attemptIds:[inBatch.attemptId]}));
  const r=await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[ok.attemptId,inBatch.attemptId,eqa.attemptId]}));
  expect(r.items).toEqual([{attemptId:ok.attemptId,outcome:'MARKED'},{attemptId:inBatch.attemptId,outcome:'REFUSED',code:'OUT_LAB_NOT_READY'},{attemptId:eqa.attemptId,outcome:'REFUSED',code:'OUT_LAB_EQA'}]);
  expect(await stateOf(inBatch.attemptId)).toBe('Assigned');expect(await stateOf(eqa.attemptId)).toBe('Ready');
 });
 it('a second mark is ALREADY_MARKED and writes nothing',async()=>{
  const a=await receivedCase(f);
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const r=await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  expect(r.items[0]).toEqual({attemptId:a.attemptId,outcome:'ALREADY_MARKED'});expect(await events(a.attemptId,'OUT_LAB_SET')).toBe(1);
 });
 it('cancel returns the sample to Ready and to the task list',async()=>{
  const a=await receivedCase(f);
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  expect(await f.run(t=>cancelOutLab(t,f.u.staff,{attemptId:a.attemptId}))).toEqual({attemptId:a.attemptId,state:'Ready'});
  expect(await stateOf(a.attemptId)).toBe('Ready');expect(await events(a.attemptId,'OUT_LAB_CLEARED')).toBe(1);expect(await listed(a.attemptId)).toBe(true);
 });
 it('cancel of a sample that is not marked is refused',async()=>{
  const a=await receivedCase(f);
  await expect(f.run(t=>cancelOutLab(t,f.u.staff,{attemptId:a.attemptId}))).rejects.toMatchObject({code:'OUT_LAB_NOT_MARKED'});
 });
 it('batch assignment cannot take a SentOutLab attempt by exact id',async()=>{
  const a=await receivedCase(f);
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const b=await f.run(t=>batch.createBatch(t,f.u.staff));
  const r=await f.run(t=>batch.assignToBatch(t,f.u.staff,{batchId:b.batchId,expectedVersion:0,attemptIds:[a.attemptId]}));
  expect(r).toMatchObject({placed:[],rejected:[{attemptId:a.attemptId}]});
  expect(await stateOf(a.attemptId)).toBe('SentOutLab');
 });
 it('needs batch.assign write: an auditor is refused',async()=>{
  const a=await receivedCase(f);
  await expect(f.run(t=>markOutLab(t,f.u.auditor,{attemptIds:[a.attemptId]}))).rejects.toMatchObject({status:403});
  expect(await stateOf(a.attemptId)).toBe('Ready');
 });
});

describe('ส่ง OUT LAB is shown',()=>{
 it('the registry lists a marked sample as testing with outLab true, and false after cancel',async()=>{
  const a=await receivedCase(f);
  const row=async()=>(await f.run(t=>listP2Cases(t,f.u.staff,{q:a.ln}))).cases.find(c=>c.id===a.caseId)!;
  expect((await row()).outLab).toBe(false);
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  expect(await row()).toMatchObject({status:'testing',outLab:true});
  await f.run(t=>cancelOutLab(t,f.u.staff,{attemptId:a.attemptId}));
  expect((await row()).outLab).toBe(false);
 });
 it('the case data carries who marked it and when',async()=>{
  const a=await receivedCase(f);
  expect((await f.run(t=>getCase(t,f.u.staff,a.caseId))).outLab).toBeNull();
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const c=await f.run(t=>getCase(t,f.u.staff,a.caseId));
  expect(c.outLab).toMatchObject({attemptId:a.attemptId,markedBy:expect.any(String)});expect(Date.parse(c.outLab!.markedAt)).not.toBeNaN();
 });
 it('worklist counts leave a marked sample out of ready and decision',async()=>{
  const a=await receivedCase(f);
  const counts=async()=>(await f.run(t=>labWorklistPage(t,f.u.staff,{tab:'READY'}))).counts;
  const before=await counts();
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const after=await counts();
  expect(after.READY+after.GATE_BLOCKED).toBe(before.READY+before.GATE_BLOCKED-1);expect(after.DECISION).toBe(before.DECISION);
 });
});
