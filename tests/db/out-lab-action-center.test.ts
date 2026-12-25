import {it,expect,beforeEach,afterEach} from 'vitest';
import {testDatabase} from '../helpers/database';
import {labUsers,syntheticCase,receiveS1,attemptOf,tx,setPendingPolicy,version} from '../helpers/lab';
import {actionCenter} from '../../packages/lab/intake';
import {attemptFacts} from '../../packages/lab/core';
import {createBatch,assignToBatch,updateSheetPlan,planCheck,finalizeSheet} from '../../packages/lab/batch';
import {labWorklist} from '../../packages/lab/worklist';
import {listP2Cases} from '../../packages/p2/service';
import type {PGlite} from '@electric-sql/pglite';

// Owner 2026-12-25: a sample already on a Task List (even analysed in HALOS) can be sent to an outside lab from the Action Center.
// The attempt done here is closed like a Re-Library, and a new attempt is created already marked ส่ง OUT LAB: our HALOS result is never
// reported, the outside PDF is the only result. No repeat stays open (no "ตรวจซ้ำ" badge, not counted as a Re-Library/Re-Extraction).
type Db=Awaited<ReturnType<typeof testDatabase>>;type U=Awaited<ReturnType<typeof labUsers>>;
let db:Db,u:U;
beforeEach(async()=>{db=await testDatabase();u=await labUsers(db);await setPendingPolicy(db,u,'PROCEED_SYNTHETIC_LABELLED');});
afterEach(async()=>{await db.close();});
const fact=async(id:string)=>(await attemptFacts(db as unknown as PGlite,'a.id=$1',[id]))[0];
async function onTaskList(){
 const c=await tx(db,t=>syntheticCase(t,u));await tx(db,t=>receiveS1(t,c));const a=await attemptOf(db,c.roundId);
 const b=await tx(db,t=>createBatch(t,u.staff)),V=()=>version(db,b.batchId);
 await tx(db,async t=>assignToBatch(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),attemptIds:[a.id]}));
 await tx(db,async t=>updateSheetPlan(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),sheetNumber:1,plannedWorkDate:'2026-12-25',plannedOperator:'SYNTHETIC',plannedExtractionLot:null,plannedExtractionExpiry:null,plannedLibraryLot:null,plannedLibraryExpiry:null}));
 await tx(db,async t=>planCheck(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),sheetNumber:1,confirm:{controlsAtTemplate:true,identifiersMatch:true,noDuplicates:true}}));
 await tx(db,async t=>finalizeSheet(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),sheetNumber:1}));
 return {...c,attemptId:a.id};
}
const outLab=(attemptId:string,o:Record<string,unknown>={})=>tx(db,t=>actionCenter(t,u.staff,{attemptId,kind:'OUT_LAB',stage:'ABNORMAL_RESULT',reasonCode:'ABNORMAL_RESULT',note:'SYNTHETIC send to the outside lab',...o})) as Promise<{attemptId:string;attemptNumber:number}>;

it('closes the attempt on the Task List and creates a new attempt already marked ส่ง OUT LAB, with no open repeat',async()=>{
 const c=await onTaskList();
 const r=await outLab(c.attemptId);
 const parent=await fact(c.attemptId);
 expect(parent.attempt_state).toBe('Superseded');expect(parent.qc_failed_stage).toBe('ABNORMAL_RESULT');
 expect(r.attemptNumber).toBe(2);
 const child=await fact(r.attemptId);
 expect(child.attempt_state).toBe('SentOutLab');expect(child.round_id).toBe(c.roundId);
 expect((await db.query<{n:number}>("SELECT count(*)::int n FROM attempt_event WHERE attempt_id=$1 AND event_type='OUT_LAB_SET'",[r.attemptId])).rows[0].n).toBe(1);
 const w=(await db.query<{level:string;state:string;reason_code:string}>('SELECT level,state,reason_code FROM repeat_work_order WHERE parent_attempt_id=$1',[c.attemptId])).rows[0];
 expect(w).toEqual({level:'OUT_LAB',state:'Completed',reason_code:'ABNORMAL_RESULT'});
 // Not on any lab task list, and the registry shows ส่ง OUT LAB, not ตรวจซ้ำ.
 expect((await tx(db,t=>labWorklist(t,u.staff))).attempts.some(a=>a.attemptId===r.attemptId)).toBe(false);
 const row=(await tx(db,t=>listP2Cases(t,u.staff,{q:c.ln}))).cases.find(x=>x.id===c.caseId)!;
 expect(row).toMatchObject({outLab:true,repeat:false});
});

it('works for a sample whose QC failed after the S1 repeat limit, where Re-Library is no longer allowed',async()=>{
 const c=await onTaskList();
 const r2=await tx(db,t=>actionCenter(t,u.staff,{attemptId:c.attemptId,kind:'RE_LIBRARY',stage:'ABNORMAL_RESULT',reasonCode:'ABNORMAL_RESULT',note:'SYNTHETIC first repeat'})) as {attemptId:string};
 const b=await tx(db,t=>createBatch(t,u.staff)),V=()=>version(db,b.batchId);
 await tx(db,async t=>assignToBatch(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),attemptIds:[r2.attemptId]}));
 await tx(db,async t=>updateSheetPlan(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),sheetNumber:1,plannedWorkDate:'2026-12-25',plannedOperator:'SYNTHETIC',plannedExtractionLot:null,plannedExtractionExpiry:null,plannedLibraryLot:null,plannedLibraryExpiry:null}));
 await tx(db,async t=>planCheck(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),sheetNumber:1,confirm:{controlsAtTemplate:true,identifiersMatch:true,noDuplicates:true}}));
 await tx(db,async t=>finalizeSheet(t,u.staff,{batchId:b.batchId,expectedVersion:await V(),sheetNumber:1}));
 const r3=await tx(db,t=>actionCenter(t,u.staff,{attemptId:r2.attemptId,kind:'RE_LIBRARY',stage:'ABNORMAL_RESULT',reasonCode:'ABNORMAL_RESULT',note:'SYNTHETIC second repeat'})) as {attemptId:string;attemptNumber:number};
 expect(r3.attemptNumber).toBe(3);
 // -3 is Ready; put it on a Task List again so it can fail, then Re-Library is refused but ส่ง OUT LAB is allowed.
 const b3=await tx(db,t=>createBatch(t,u.staff)),V3=()=>version(db,b3.batchId);
 await tx(db,async t=>assignToBatch(t,u.staff,{batchId:b3.batchId,expectedVersion:await V3(),attemptIds:[r3.attemptId]}));
 await tx(db,async t=>updateSheetPlan(t,u.staff,{batchId:b3.batchId,expectedVersion:await V3(),sheetNumber:1,plannedWorkDate:'2026-12-25',plannedOperator:'SYNTHETIC',plannedExtractionLot:null,plannedExtractionExpiry:null,plannedLibraryLot:null,plannedLibraryExpiry:null}));
 await tx(db,async t=>planCheck(t,u.staff,{batchId:b3.batchId,expectedVersion:await V3(),sheetNumber:1,confirm:{controlsAtTemplate:true,identifiersMatch:true,noDuplicates:true}}));
 await tx(db,async t=>finalizeSheet(t,u.staff,{batchId:b3.batchId,expectedVersion:await V3(),sheetNumber:1}));
 await expect(tx(db,t=>actionCenter(t,u.staff,{attemptId:r3.attemptId,kind:'RE_LIBRARY',stage:'ABNORMAL_RESULT',reasonCode:'ABNORMAL_RESULT',note:'SYNTHETIC third repeat'}))).rejects.toMatchObject({code:'RESAMPLING_REQUIRED_AFTER_S1_REPEAT'});
 const r4=await outLab(r3.attemptId);
 expect(r4.attemptNumber).toBe(4);expect((await fact(r4.attemptId)).attempt_state).toBe('SentOutLab');
});

it('a sample still waiting for a Task List is refused here (it uses the ส่ง OUT LAB button), and a reason is required',async()=>{
 const c=await tx(db,t=>syntheticCase(t,u));await tx(db,t=>receiveS1(t,c));const a=await attemptOf(db,c.roundId);
 await expect(outLab(a.id)).rejects.toMatchObject({code:'OUT_LAB_ACTION_REQUIRES_LAB_WORK'});
 expect((await fact(a.id)).attempt_state).toBe('Ready');
 const t=await onTaskList();
 await expect(outLab(t.attemptId,{reasonCode:undefined})).rejects.toMatchObject({code:'REASON_CODE_INVALID'});
 expect((await fact(t.attemptId)).attempt_state).toBe('Assigned');
});

it('needs the ส่ง OUT LAB permission (batch.assign write): an auditor is refused and nothing changes',async()=>{
 const c=await onTaskList();
 await expect(tx(db,t=>actionCenter(t,u.auditor,{attemptId:c.attemptId,kind:'OUT_LAB',stage:'ABNORMAL_RESULT',reasonCode:'ABNORMAL_RESULT',note:'SYNTHETIC auditor try'}))).rejects.toMatchObject({status:403});
 expect((await fact(c.attemptId)).attempt_state).toBe('Assigned');
});

// The sample analysed in HALOS (state set directly with triggers off: HALOS evidence is not the subject here): AnalysisComplete, and
// FinalQcAccepted (our report issued, not sent). Both are closed and the new attempt is ส่ง OUT LAB.
it('a sample already analysed in HALOS (AnalysisComplete or FinalQcAccepted, not sent) goes to ส่ง OUT LAB',async()=>{
 for(const analysed of ['AnalysisComplete','FinalQcAccepted']){
  const c=await onTaskList();
  // HALOS evidence is out of scope here: the state is set with triggers off (same pattern as tests/db/anc-dashboard.test.ts).
  await tx(db,async t=>{await t.query('SET LOCAL session_replication_role=replica');await t.query('UPDATE analytical_attempt SET state=$2 WHERE id=$1',[c.attemptId,analysed]);});
  expect((await fact(c.attemptId)).attempt_state).toBe(analysed);
  await expect(outLab(c.attemptId,{stage:'QC1'})).rejects.toMatchObject({code:'ABNORMAL_RESULT_STAGE_REQUIRED'});
  const r=await outLab(c.attemptId);
  const parent=await fact(c.attemptId);
  expect(parent.attempt_state).toBe('Superseded');expect(parent.qc_failed_stage).toBe('ABNORMAL_RESULT');
  expect((await fact(r.attemptId)).attempt_state).toBe('SentOutLab');
 }
});
