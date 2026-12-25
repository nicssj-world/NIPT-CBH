import {describe,it,expect,beforeEach,afterEach} from 'vitest';
import {resultFixture,receivedCase,importReport,rowVersion,pdfDate,type ResultFixture} from '../helpers/results';
import {proposeLink,decideLink,caseUploadCheck,caseUploadConfirm} from '../../packages/results/service';
import {syntheticReportPdf} from '../../tools/his-simulator/result-pdf';
import {orderRedraw} from '../../packages/lab/intake';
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
 it('the case data carries when it was marked, not who',async()=>{
  const a=await receivedCase(f);
  expect((await f.run(t=>getCase(t,f.u.staff,a.caseId))).outLab).toBeNull();
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const c=await f.run(t=>getCase(t,f.u.staff,a.caseId));
  expect(c.outLab).toEqual({attemptId:a.attemptId,markedAt:expect.any(String)}); // Owner 2026-12-23: no name of who marked itexpect(Date.parse(c.outLab!.markedAt)).not.toBeNaN();
 });
 it('ANC sees ส่ง OUT LAB on the case with the time only',async()=>{
  const a=await receivedCase(f);await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const c=await f.run(t=>getCase(t,f.u.anc,a.caseId));
  expect(c.outLab).toEqual({attemptId:a.attemptId,markedAt:expect.any(String)});expect(Date.parse(c.outLab!.markedAt)).not.toBeNaN();
 });
 it('the case page offers ส่ง OUT LAB for a waiting sample, only to batch.assign users, and not once marked',async()=>{
  const a=await receivedCase(f);
  expect(await f.run(t=>getCase(t,f.u.staff,a.caseId))).toMatchObject({canOutLab:true,outLabReady:a.attemptId});
  expect(await f.run(t=>getCase(t,f.u.auditor,a.caseId))).toMatchObject({canOutLab:false,outLabReady:null});
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  expect(await f.run(t=>getCase(t,f.u.staff,a.caseId))).toMatchObject({canOutLab:true,outLabReady:null});
 });
 it('the ส่ง OUT LAB tab lists the marked samples with their count, and only them',async()=>{
  const a=await receivedCase(f),b=await receivedCase(f);
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const page=await f.run(t=>labWorklistPage(t,f.u.staff,{tab:'OUT_LAB'}));
  expect(page.attempts.map(x=>x.attemptId)).toContain(a.attemptId);expect(page.attempts.map(x=>x.attemptId)).not.toContain(b.attemptId);
  expect(page.attempts.find(x=>x.attemptId===a.attemptId)).toMatchObject({attemptState:'SentOutLab',category:'OUT_LAB'});
  expect(page.counts.OUT_LAB).toBe(page.attempts.length);
  await f.run(t=>cancelOutLab(t,f.u.staff,{attemptId:a.attemptId}));
  expect((await f.run(t=>labWorklistPage(t,f.u.staff,{tab:'OUT_LAB'}))).attempts.map(x=>x.attemptId)).not.toContain(a.attemptId);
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

// The outside lab prints its own Lab Number, and its DOB / collection date need not agree with ours: only the HN is ours.
const outsidePdf=(c:{hn:string},o:{dob?:string;collection?:string}={})=>({kind:'SINGLETON' as const,labNumber:'XL'+randomUUID().replaceAll('-','').slice(0,8).toUpperCase(),hn:c.hn,dob:o.dob??'02-Feb-1985',collection:o.collection??pdfDate('2026-10-03'),gaWeeks:17,gaDays:6,sex:null});
const linkOf=async(versionId:string)=>(await f.db.query<{state:string;round_id:string|null;link_mode:string|null}>('SELECT state,round_id,link_mode FROM result_report_version WHERE id=$1',[versionId])).rows[0];
const contractOf=async(versionId:string)=>(await f.db.query<{c:string|null}>("SELECT match_evidence->>'contract' c FROM result_link_event WHERE version_id=$1 AND event='AUTO_LINKED'",[versionId])).rows[0]?.c??null;

describe('ส่ง OUT LAB matching by HN',()=>{
 it('links a PDF with another lab number, DOB and collection date to the marked sample by HN',async()=>{
  const a=await receivedCase(f);await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const r=await importReport(f,outsidePdf(a));
  expect(await linkOf(r.versionId)).toMatchObject({round_id:a.roundId,link_mode:'AUTO_UNIQUE'});
  expect(await contractOf(r.versionId)).toBe('OUT-LAB-HN-v1');
 });
 it('the same kind of PDF for a sample that is not marked stays Unlinked',async()=>{
  const a=await receivedCase(f);
  const r=await importReport(f,outsidePdf(a));
  expect(await linkOf(r.versionId)).toMatchObject({state:'Unlinked',round_id:null});
 });
 it('an HN on two marked samples links neither',async()=>{
  const hn='99000'+String(Date.now()).slice(-7);
  const a=await receivedCase(f,{hn}),b=await receivedCase(f,{hn});
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId,b.attemptId]}));
  const r=await importReport(f,outsidePdf(a));
  expect(await linkOf(r.versionId)).toMatchObject({state:'Unlinked',round_id:null});
 });
 it('an HN on a marked sample and on a not-marked sample links neither',async()=>{
  const hn='99000'+String(Date.now()).slice(-7);
  const a=await receivedCase(f,{hn}),b=await receivedCase(f,{hn});
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const r=await importReport(f,{...outsidePdf(a),labNumber:b.labNumber,dob:'31-Mar-1996',collection:pdfDate(b.collection)});
  expect(await linkOf(r.versionId)).toMatchObject({state:'Unlinked',round_id:null});
 });
 it('a manual link to a marked sample needs only the HN',async()=>{
  const a=await receivedCase(f);
  const r=await importReport(f,outsidePdf(a));expect((await linkOf(r.versionId)).state).toBe('Unlinked');
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  await f.run(async t=>proposeLink(t,f.u.staff,{versionId:r.versionId,roundId:a.roundId,attemptId:a.attemptId,reason:'SYNTHETIC person links the outside-lab PDF',expectedRowVersion:(await rowVersion(f,r.versionId)).row_version}));
  await f.run(async t=>decideLink(t,f.u.certifier,{versionId:r.versionId,decision:'APPROVE',reason:'SYNTHETIC second person approves',expectedRowVersion:(await rowVersion(f,r.versionId)).row_version}));
  expect(await linkOf(r.versionId)).toMatchObject({round_id:a.roundId,link_mode:'MANUAL_REVIEWED'});
  expect((await linkOf(r.versionId)).state).not.toBe('LinkConflict');
 });
 it('the case page upload accepts an outside-lab PDF for a marked sample by HN',async()=>{
  const a=await receivedCase(f);await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const target={caseId:a.caseId,roundId:a.roundId,attemptId:a.attemptId};
  const check=await f.run(t=>caseUploadCheck(t,f.u.staff,f.store,{target,name:'outside-lab-case-upload.pdf',bytes:syntheticReportPdf(outsidePdf(a))}));
  expect(check).toMatchObject({outcome:'READY'});
  const done=await f.run(t=>caseUploadConfirm(t,f.u.staff,{target,intakeId:check.intakeId})) as {versionId:string;next:string};
  expect(done.next).not.toContain('ต้องจับคู่');
 });
 it('the case page upload still refuses that PDF for a sample that is not marked',async()=>{
  const a=await receivedCase(f);
  const target={caseId:a.caseId,roundId:a.roundId,attemptId:a.attemptId};
  const check=await f.run(t=>caseUploadCheck(t,f.u.staff,f.store,{target,name:'outside-lab-unmarked.pdf',bytes:syntheticReportPdf(outsidePdf(a))}));
  expect(check).toMatchObject({outcome:'REFUSED',code:'IDENTITY_CONFLICT_WITH_SELECTED_CASE'});
 });
 it('Re-Sampling while the sample is with the outside lab stops it, and it can no longer be cancelled',async()=>{
  const a=await receivedCase(f);await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  const r=await f.run(t=>orderRedraw(t,f.u.certifier,{caseId:a.caseId,reasonCode:'OTHER',note:'SYNTHETIC outside lab asked for a new specimen'}));
  expect(r.stoppedAttempts).toBe(1);
  expect(await stateOf(a.attemptId)).toBe('Stopped');
  await expect(f.run(t=>cancelOutLab(t,f.u.staff,{attemptId:a.attemptId}))).rejects.toMatchObject({code:'OUT_LAB_NOT_MARKED'});
 });
 it('cancel is refused once a result is linked',async()=>{
  const a=await receivedCase(f);await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[a.attemptId]}));
  await importReport(f,outsidePdf(a));
  await expect(f.run(t=>cancelOutLab(t,f.u.staff,{attemptId:a.attemptId}))).rejects.toMatchObject({code:'OUT_LAB_RESULT_LINKED'});
  expect(await stateOf(a.attemptId)).toBe('SentOutLab');
 });
});
