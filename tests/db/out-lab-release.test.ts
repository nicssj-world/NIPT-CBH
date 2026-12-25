import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import os from 'node:os';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {task3Fixture} from '../helpers/task3';
import {pdfDate} from '../helpers/results';
import {syntheticReportPdf} from '../../tools/his-simulator/result-pdf';
import {registerIntake,parseIntake} from '../../packages/results/intake';
import {previewCompletion,confirmCompletion} from '../../packages/results/completion';
import {sendToHis,resendToHis} from '../../packages/results/send-his';
import {ancCaseResults,unlinkVersion,pickPatient} from '../../packages/results/service';
import {sendReleasedResult} from '../../packages/p6/send-result';
import {saveSystemSetting} from '../../packages/settings/direct';
import {SETTINGS} from '../../packages/settings/catalog';
import {syntheticProfile} from '../../packages/p6/res';
import {markOutLab} from '../../packages/lab/out-lab';
import {actionCenter} from '../../packages/lab/intake';
import {nhsoBoard} from '../../packages/results/nhso-entry';
import {labWorklistPage} from '../../packages/lab/worklist';
import type {ReportSpec} from '../../tools/his-simulator/result-pdf';

// Owner 2026-12-23 (ส่ง OUT LAB): after the PDF comes back the flow is the one every result has — import, "รออนุมัติผลและส่ง HIS",
// "ส่ง HIS" (PDF -> CFS, .res + .ok -> RES) — without our Run, Sequencing or QC, and the sample becomes "ออกผลแล้ว" (Final).
const BATCHED=[{ln:'9900099511',hn:'9900099951',pregnancy:'Singleton' as const,sheet:1 as const},{ln:'9900099512',hn:'9900099952',pregnancy:'Singleton' as const,sheet:2 as const},{ln:'9900099513',hn:'9900099953',pregnancy:'Twins' as const,sheet:3 as const}];
type F=Awaited<ReturnType<typeof task3Fixture>>;
const outsidePdf=(hn:string,o:Partial<ReportSpec>={}):ReportSpec=>({kind:'SINGLETON',labNumber:'XL'+randomUUID().replaceAll('-','').slice(0,8).toUpperCase(),hn,dob:'02-Feb-1985',collection:pdfDate('2026-10-03'),gaWeeks:17,gaDays:6,sex:null,...o});
async function imported(f:F,spec:ReportSpec){
 const intakeId=await f.run(t=>registerIntake(t,f.store,{source:'UPLOAD',relativePath:null,originalName:`SYNTHETIC-outlab-${randomUUID().slice(0,8)}.pdf`,actorId:f.admin.id,jobId:null},syntheticReportPdf(spec)));
 await f.run(t=>parseIntake(t,f.store,intakeId,{maxBytes:10000000,acceptZip:true}));
 return intakeId;
}
const stateOf=async(f:F,id:string)=>(await f.db.query<{state:string}>('SELECT state FROM analytical_attempt WHERE id=$1',[id])).rows[0].state;
// Owner 2026-12-25: a ส่ง OUT LAB result is never listed on the สปสช. entry page (any tab).
const nhsoIds=async(f:F)=>{const ids:string[]=[];for(const tab of ['PENDING','DONE','NOT_NHSO'] as const)ids.push(...(await f.run(t=>nhsoBoard(t,f.admin,{tab}))).rows.map(r=>r.resultId));return ids;};
const rv=async(f:F,id:string)=>(await f.db.query<{row_version:number}>('SELECT row_version FROM result_report_version WHERE id=$1',[id])).rows[0].row_version;

it('a marked sample goes import -> รออนุมัติผลและส่ง HIS -> ส่ง HIS -> CFS + RES, becomes Final and shows in ดูผลตรวจ',async()=>{
 const f=await task3Fixture([...BATCHED,{ln:'9900099514',hn:'9900099954',pregnancy:'Singleton',sheet:1,noBatch:true}]);
 const out=await fs.mkdtemp(path.join(os.tmpdir(),'nipt-outlab-')),resDir=path.join(out,'res'),pdfDir=path.join(out,'cfs');
 try{
  await fs.mkdir(resDir);await fs.mkdir(pdfDir);
  const w=f.waiting[0];
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[w.attemptId]}));
  const intakeId=await imported(f,outsidePdf(w.hn));
  const p=(await f.run(t=>previewCompletion(t,f.admin,{intakeIds:[intakeId]}))).items[0];
  expect(p).toMatchObject({ready:true,reasons:[]});expect(p.candidate!.attempt.id).toBe(w.attemptId);
  const done=await f.run(t=>confirmCompletion(t,f.admin,{idempotencyKey:randomUUID(),abnormalAcknowledged:false,items:[{intakeId,caseId:w.caseId,roundId:w.roundId,attemptId:w.attemptId}]}));
  expect(done.items[0]).toMatchObject({outcome:'PendingCertification'});
  const versionId=done.items[0].versionId!;
  expect(await stateOf(f,w.attemptId)).toBe('SentOutLab');
  expect((await f.run(t=>labWorklistPage(t,f.admin,{tab:'OUT_LAB',pageSize:100}))).attempts.map(x=>x.attemptId)).toContain(w.attemptId); // waiting: still in ส่ง OUT LAB // Owner: "ออกผลแล้ว" at ส่ง HIS, like every result
  const expectedRowVersion=await rv(f,versionId);
  const sent=await f.run(t=>sendToHis(t,f.admin,{idempotencyKey:randomUUID(),reviewConfirmed:true,abnormalAcknowledged:false,items:[{versionId,expectedRowVersion}]}));
  expect(sent.items[0]).toMatchObject({outcome:'CertifiedReleased'});
  expect(await stateOf(f,w.attemptId)).toBe('Final');
  // Owner 2026-12-25: with its result sent the sample leaves the ส่ง OUT LAB tab and is listed under วิเคราะห์เสร็จ.
  const tabIds=async(tab:'OUT_LAB'|'COMPLETED')=>(await f.run(t=>labWorklistPage(t,f.admin,{tab,pageSize:100}))).attempts.map(x=>x.attemptId);
  expect(await tabIds('OUT_LAB')).not.toContain(w.attemptId);expect(await tabIds('COMPLETED')).toContain(w.attemptId);
  const releaseId=(await f.db.query<{id:string}>("SELECT id FROM result_release WHERE version_id=$1 AND state='Active'",[versionId])).rows[0].id;
  await f.run(t=>saveSystemSetting(t,f.admin,'his_outbound',{...SETTINGS.his_outbound.default,resDestinationPath:resDir,pdfDestinationPath:pdfDir,resProfile:{...syntheticProfile,syntheticOnly:false,version:'TEST-OUTLAB-1'},operatorHisId:'TESTOP^ผู้ส่งผล'}));
  const first=await sendReleasedResult(f.db,releaseId,f.store);
  if(!('sent' in first)||!first.sent)throw Error(JSON.stringify(first));
  expect(await fs.readdir(pdfDir)).toEqual([first.pdfName]);
  expect(first.pdfName).toBe(`${w.hn}_${w.ln}.pdf`); // no Run of ours: the name without a run
  expect((await fs.readdir(resDir)).sort()).toEqual([first.okName,first.resName].sort());
  await f.run(t=>resendToHis(t,f.admin,{versionId}));
  expect(await sendReleasedResult(f.db,releaseId,f.store,{resend:true})).toMatchObject({sent:true});
  // ดูผลตรวจ: the released round carries the parsed values like any result.
  const view=JSON.stringify(await f.run(t=>ancCaseResults(t,f.admin,w.caseId)));
  expect(view).toContain('Low Risk');expect(view).toContain(releaseId);
  expect(await nhsoIds(f)).not.toContain(releaseId);
 }finally{vi.unstubAllEnvs();await f.close();await fs.rm(out,{recursive:true,force:true});}
},300000);

it('an outside-lab result still needs the abnormal tick, and unlinking before ส่ง HIS keeps the sample with the outside lab',async()=>{
 const f=await task3Fixture([...BATCHED,{ln:'9900099514',hn:'9900099954',pregnancy:'Singleton',sheet:1,noBatch:true}]);
 try{
  const w=f.waiting[0];
  await f.run(t=>markOutLab(t,f.u.staff,{attemptIds:[w.attemptId]}));
  const intakeId=await imported(f,outsidePdf(w.hn,{risks:['High Risk','Low Risk','Low Risk']}));
  const item={intakeId,caseId:w.caseId,roundId:w.roundId,attemptId:w.attemptId};
  expect((await f.run(t=>confirmCompletion(t,f.admin,{idempotencyKey:randomUUID(),abnormalAcknowledged:false,items:[item]}))).items[0]).toMatchObject({outcome:'HOLD',code:'ABNORMAL_ACK_REQUIRED'});
  const done=await f.run(t=>confirmCompletion(t,f.admin,{idempotencyKey:randomUUID(),abnormalAcknowledged:true,items:[item]}));
  expect(done.items[0]).toMatchObject({outcome:'PendingCertification'});
  const versionId=done.items[0].versionId!;
  await f.run(async t=>unlinkVersion(t,f.admin,{versionId,reason:'SYNTHETIC wrong patient, unlink before sending',expectedRowVersion:await rv(f,versionId)}));
  expect(await stateOf(f,w.attemptId)).toBe('SentOutLab');
  // Linked again by hand (หน้าผลตรวจ: เลือกผู้ป่วย) to the same sample: it can still be sent to HIS and the sample becomes Final.
  const picked=await f.run(async t=>pickPatient(t,f.admin,{versionId,expectedRowVersion:await rv(f,versionId),caseId:w.caseId,roundId:w.roundId,attemptId:w.attemptId,abnormalAcknowledged:true}));
  expect(picked.reviewSkipped).toBeUndefined();
  const sent=await f.run(async t=>sendToHis(t,f.admin,{idempotencyKey:randomUUID(),reviewConfirmed:true,abnormalAcknowledged:true,items:[{versionId,expectedRowVersion:await rv(f,versionId)}]}));
  expect(sent.items[0]).toMatchObject({outcome:'CertifiedReleased'});
  expect(await stateOf(f,w.attemptId)).toBe('Final');
 }finally{vi.unstubAllEnvs();await f.close();}
},300000);


it('ส่ง OUT LAB from the Action Center for a sample on a Task List: the outside PDF links by HN, is sent to HIS, the sample becomes Final, not on the สปสช. page',async()=>{
 const f=await task3Fixture(BATCHED);
 try{
  const b=(await f.db.query<{id:string;case_id:string;round_id:string;state:string}>("SELECT a.id,a.case_id,a.round_id,a.state FROM analytical_attempt a JOIN nipt_case c ON c.id=a.case_id JOIN p2_case_identity i ON i.case_id=c.id WHERE i.hn=$1",[BATCHED[0].hn])).rows[0];
  expect(['Assigned','InProgress']).toContain(b.state);
  const r=await f.run(t=>actionCenter(t,f.u.staff,{attemptId:b.id,kind:'OUT_LAB',stage:'ABNORMAL_RESULT',reasonCode:'ABNORMAL_RESULT',note:'SYNTHETIC abnormal, send to the outside lab'})) as {attemptId:string};
  expect(await stateOf(f,b.id)).toBe('Superseded');expect(await stateOf(f,r.attemptId)).toBe('SentOutLab');
  const intakeId=await imported(f,outsidePdf(BATCHED[0].hn));
  const p=(await f.run(t=>previewCompletion(t,f.admin,{intakeIds:[intakeId]}))).items[0];
  expect(p).toMatchObject({ready:true,reasons:[]});expect(p.candidate!.attempt.id).toBe(r.attemptId);
  const done=await f.run(t=>confirmCompletion(t,f.admin,{idempotencyKey:randomUUID(),abnormalAcknowledged:false,items:[{intakeId,caseId:b.case_id,roundId:b.round_id,attemptId:r.attemptId}]}));
  expect(done.items[0]).toMatchObject({outcome:'PendingCertification'});
  const versionId=done.items[0].versionId!;
  const sent=await f.run(async t=>sendToHis(t,f.admin,{idempotencyKey:randomUUID(),reviewConfirmed:true,abnormalAcknowledged:false,items:[{versionId,expectedRowVersion:await rv(f,versionId)}]}));
  expect(sent.items[0]).toMatchObject({outcome:'CertifiedReleased'});
  expect(await stateOf(f,r.attemptId)).toBe('Final');
  const releaseId=(await f.db.query<{id:string}>("SELECT id FROM result_release WHERE version_id=$1 AND state='Active'",[versionId])).rows[0].id;
  expect(await nhsoIds(f)).not.toContain(releaseId);
 }finally{vi.unstubAllEnvs();await f.close();}
},300000);
