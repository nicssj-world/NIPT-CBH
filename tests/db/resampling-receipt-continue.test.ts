import {it,expect} from 'vitest';
import {inboundFixture,register,registrar,writePet,cycle} from '../helpers/inbound';
import {tx,labUsers,version} from '../helpers/lab';
import {createBatch,assignToBatch,updateSheetPlan,planCheck,finalizeSheet} from '../../packages/lab/batch';
import {orderRedraw} from '../../packages/lab/intake';
import {attemptFacts,candidatePrintedId} from '../../packages/lab/core';

/**
 * Owner 2026-12-02: after the lab orders Re-Sampling and the new tube arrives (a newer HIS PET for the same LN),
 * the case must continue: same stored Halos base, suffix R only on display, redraw request closed, a Ready attempt.
 */
it('Re-Sampling: wrong or older PET is not accepted; the genuine newer PET closes the request and leaves a Ready attempt with the same base + R',async()=>{
 const f=await inboundFixture();try{
  const ln='990001009301',hn='9900001301',caseId=await register(f,{ln,hn}),{lab}=await registrar(f.db);
  await f.db.exec(await (await import('node:fs/promises')).readFile('packages/db/roles.sql','utf8'));
  const run=async(day:string)=>{await f.db.query('SET ROLE worker_rw');try{return await cycle(f,{now:new Date(`${day.slice(0,4)}-${day.slice(4,6)}-${day.slice(6,8)}T05:00:00Z`)});}finally{await f.db.query('RESET ROLE');}};
  const review=async(roundId:string)=>{await f.db.query("INSERT INTO p2_paper_review(case_id,round_id,kind,template_version,document_reference,panel,status,location,reason,verifier_id) VALUES($1,$2,'REQUEST','SYNTHETIC-FM01-v1','SYNTHETIC-DOC','{\"pregnancyType\":\"Singleton\"}','Verified','SYNTHETIC','SYNTHETIC resampling continue',$3)",[caseId,roundId,lab.id]);};
  const latest=async()=>(await attemptFacts(f.db,'a.case_id=$1 ORDER BY a.overall_ordinal DESC LIMIT 1',[caseId]))[0];

  // S1 received through PET.
  await writePet(f.root,'20261101',{ln,hn,receivedAt:'20261101090000',specimenAt:'20261101080000'});
  expect((await run('20261101')).counts.outcome_APPLIED_S1).toBe(1);
  const s1=await latest();const base=s1.ln_halos!;await review(s1.round_id);

  // The lab presses Re-Sampling: old attempt stopped, new round waits, request open, S1 attempt is not worked any more.
  const order=await tx(f.db,db=>orderRedraw(db,lab,{caseId,reasonCode:'QC1_FAILED',note:'SYNTHETIC new specimen requested'}));
  expect(order.newRoundNumber).toBe(2);expect(order.stoppedAttempts).toBeGreaterThanOrEqual(1);
  const round=async()=>(await f.db.query<{state:string;received_at:Date|null}>('SELECT state,received_at FROM specimen_round WHERE id=$1',[order.newRoundId])).rows[0];
  const request=async()=>(await f.db.query<{state:string;close_reason:string|null}>('SELECT state,close_reason FROM redraw_request WHERE id=$1',[order.redrawRequestId])).rows[0];
  expect(await round()).toMatchObject({state:'Expected',received_at:null});expect(await request()).toMatchObject({state:'Requested'});
  expect((await f.db.query<{state:string}>('SELECT state FROM analytical_attempt WHERE id=$1',[s1.attempt_id])).rows[0].state).toBe('Stopped');

  // 1) PET of another patient on the same LN: refused, the round keeps waiting.
  await writePet(f.root,'20261102',{ln,hn:'9900099301',receivedAt:'20261102090000',specimenAt:'20261102080000'});
  expect((await run('20261102')).counts.outcome_APPLIED_REDRAW??0).toBe(0);
  expect(await round()).toMatchObject({state:'Expected',received_at:null});expect(await request()).toMatchObject({state:'Requested'});

  // 2) Same patient but received BEFORE the first specimen: not a new tube, S1 integrity event, still waiting.
  await writePet(f.root,'20261103',{ln,hn,receivedAt:'20261031090000',specimenAt:'20261031080000'});
  expect((await run('20261103')).counts.outcome_APPLIED_REDRAW??0).toBe(0);
  expect(await round()).toMatchObject({state:'Expected',received_at:null});expect(await request()).toMatchObject({state:'Requested'});

  const kinds=(await f.db.query<{kind:string}>('SELECT kind FROM his_intake_issue WHERE case_id=$1 ORDER BY kind',[caseId])).rows.map(r=>r.kind);
  expect(kinds).toContain('LN_REUSED_DIFFERENT_PATIENT');expect(kinds).toContain('S1_INTEGRITY_EVENT');

  // 3) Genuine newer PET: applied once.
  await writePet(f.root,'20261104',{ln,hn,receivedAt:'20261104090000',specimenAt:'20261104080000'});
  expect((await run('20261104')).counts.outcome_APPLIED_REDRAW).toBe(1);
  expect(await round()).toMatchObject({state:'ReceivedInHIS'});expect((await round()).received_at).not.toBeNull();
  expect(await request()).toMatchObject({state:'Completed',close_reason:'RECEIVED_HIS_PET'});

  // The work can go on: same stored base, a Ready attempt on the new round, display = base + R.
  const next=await latest();
  expect(next.round_id).toBe(order.newRoundId);expect(next.round_number).toBe(2);expect(next.attempt_state).toBe('Ready');
  expect(next.ln_halos).toBe(base);
  await review(next.round_id);
  const full=(await attemptFacts(f.db,'a.id=$1',[next.attempt_id]))[0];
  expect(candidatePrintedId(full).id).toBe(base+'R-1');
  expect((await f.db.query<{ln_halos:string;original_round_id:string}>('SELECT ln_halos,original_round_id FROM specimen_lab_number WHERE round_id=$1',[order.newRoundId])).rows[0]).toEqual({ln_halos:base,original_round_id:s1.round_id});

  // Sending the same PET again changes nothing (no second round, no second attempt).
  expect((await run('20261105')).counts.outcome_APPLIED_REDRAW??0).toBe(0);
  expect((await f.db.query('SELECT id FROM analytical_attempt WHERE round_id=$1',[order.newRoundId])).rows).toHaveLength(1);
 }finally{await f.close();}
},120000);

/** A case whose S1 came by PET, then Re-Sampling was ordered and the new tube's PET was applied. Returns the Ready round-2 attempt. */
async function resampled(f:Awaited<ReturnType<typeof inboundFixture>>,o:{ln:string;hn:string;origin:'ANC'|'LAB_DIRECT'}){
 const caseId=await register(f,{ln:o.ln,hn:o.hn,origin:o.origin}),{lab}=await registrar(f.db);
 await f.db.exec(await (await import('node:fs/promises')).readFile('packages/db/roles.sql','utf8'));
 const run=async(day:string)=>{await f.db.query('SET ROLE worker_rw');try{return await cycle(f,{now:new Date(`${day.slice(0,4)}-${day.slice(4,6)}-${day.slice(6,8)}T05:00:00Z`)});}finally{await f.db.query('RESET ROLE');}};
 await writePet(f.root,'20261101',{ln:o.ln,hn:o.hn,receivedAt:'20261101090000',specimenAt:'20261101080000'});await run('20261101');
 const s1=(await attemptFacts(f.db,'a.case_id=$1 LIMIT 1',[caseId]))[0];
 // The Production LAB_DIRECT route: paper request + paper consent confirmed at registration (round 1); the later rounds of the case inherit it.
 if(o.origin==='LAB_DIRECT')await f.db.query(`INSERT INTO lab_operational_registration(round_id,case_id,ga_weeks,ga_days,edd,pregnancy,paper_request,paper_consent,input_sha256,actor_id) VALUES($1,$2,0,0,'2027-02-01','Singleton',true,true,$3,$4)`,[s1.round_id,caseId,'d'.repeat(64),lab.id]);
 await tx(f.db,db=>orderRedraw(db,lab,{caseId,reasonCode:'QC1_FAILED',note:'SYNTHETIC new specimen requested'}));
 await writePet(f.root,'20261104',{ln:o.ln,hn:o.hn,receivedAt:'20261104090000',specimenAt:'20261104080000'});
 expect((await run('20261104')).counts.outcome_APPLIED_REDRAW).toBe(1);
 const a=(await attemptFacts(f.db,'a.case_id=$1 ORDER BY a.overall_ordinal DESC LIMIT 1',[caseId]))[0];
 expect(a.round_number).toBe(2);expect(a.attempt_state).toBe('Ready');
 await f.db.query("INSERT INTO p2_paper_review(case_id,round_id,kind,template_version,document_reference,panel,status,location,reason,verifier_id) VALUES($1,$2,'REQUEST','SYNTHETIC-FM01-v1','SYNTHETIC-DOC','{\"pregnancyType\":\"Singleton\"}','Verified','SYNTHETIC','SYNTHETIC resampling batch',$3)",[caseId,a.round_id,lab.id]);
 return {caseId,a,base:s1.ln_halos!};
}

it('Re-Sampling LAB_DIRECT (paper route): the round-2 specimen goes into a Batch under the default HOLD policy, prints BASE+R-1 and the Task List can be finalized',async()=>{
 const f=await inboundFixture();try{
  const {a,base}=await resampled(f,{ln:'990001009311',hn:'9900001311',origin:'LAB_DIRECT'});
  const u=await labUsers(f.db);// default pending policy = HOLD: nothing is accepted "synthetically"
  const b=await tx(f.db,t=>createBatch(t,u.staff)),V=()=>version(f.db,b.batchId);
  const placed=await tx(f.db,async t=>assignToBatch(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),attemptIds:[a.attempt_id]}));
  expect(placed.rejected).toEqual([]);expect(placed.placed).toHaveLength(1);expect(placed.placed[0].printedSampleId).toBe(base+'R-1');
  expect((await attemptFacts(f.db,'a.id=$1',[a.attempt_id]))[0]).toMatchObject({attempt_state:'Assigned',printed_sample_id:base+'R-1',slot_batch_id:b.batchId});
  await tx(f.db,async t=>updateSheetPlan(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),sheetNumber:1,plannedWorkDate:'2026-11-05',plannedOperator:'SYNTHETIC',plannedExtractionLot:null,plannedExtractionExpiry:null,plannedLibraryLot:null,plannedLibraryExpiry:null}));
  await tx(f.db,async t=>planCheck(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),sheetNumber:1,confirm:{controlsAtTemplate:true,identifiersMatch:true,noDuplicates:true}}));
  await tx(f.db,async t=>finalizeSheet(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),sheetNumber:1}));
  expect((await f.db.query<{state:string}>("SELECT state FROM lab_task_sheet WHERE batch_id=$1 AND sheet_number=1",[b.batchId])).rows[0].state).toBe('PlacementFinalized');
  expect((await attemptFacts(f.db,'a.id=$1',[a.attempt_id]))[0].attempt_state).toBe('Assigned');
 }finally{await f.close();}
},120000);

// Characterization of the gate, not a promise: an ANC-origin round 2 with no clinical assessment of its own is held back by BG-06
// (and, under HOLD, by the OD-16 consent applicability), so nothing is placed silently.
it('Re-Sampling ANC origin: the round-2 specimen is NOT placed while its clinical assessment is missing; the gate names the reason',async()=>{
 const f=await inboundFixture();try{
  const {a}=await resampled(f,{ln:'990001009312',hn:'9900001312',origin:'ANC'});
  const u=await labUsers(f.db);const b=await tx(f.db,t=>createBatch(t,u.staff));
  const r=await tx(f.db,async t=>assignToBatch(t,u.staff,{batchId:b.batchId,expectedVersion:await version(t,b.batchId),attemptIds:[a.attempt_id]}));
  expect(r.placed).toEqual([]);expect(r.rejected[0].failed).toEqual(['CLINICAL_NOT_ASSESSED']);expect(r.rejected[0].pending).toEqual(['OD-16:REDRAW_CONSENT_APPLICABILITY']);
  expect((await attemptFacts(f.db,'a.id=$1',[a.attempt_id]))[0].attempt_state).toBe('Ready');
 }finally{await f.close();}
},120000);
