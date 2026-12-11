import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {task3Fixture} from '../helpers/task3';
import {pdfDate} from '../helpers/results';
import {certifyPending} from '../helpers/certify-pending';
import {syntheticReportPdf} from '../../tools/his-simulator/result-pdf';
import {registerIntake,parseIntake} from '../../packages/results/intake';
import {reviewBenchForResult} from '../../packages/lab/bench-review';
import {confirmCompletion} from '../../packages/results/completion';
import {ancCaseResults} from '../../packages/results/service';
import {releaseQueue} from '../../packages/results/release-queue';
import {saveResultNote} from '../../packages/results/result-note';

// หมายเหตุผลตรวจ (Owner 2026-12-11): after the result is issued the Lab writes one note (editable, removable, history kept);
// ANC reads it with notePopup=true (popup before the result, every time); the Lab reads it with notePopup=false and may edit.
type F=Awaited<ReturnType<typeof task3Fixture>>;
async function pending(f:F,index:number){
 const c=f.cases[index],bytes=syntheticReportPdf({kind:'SINGLETON',labNumber:c.printed,hn:c.hn,dob:'01-Jan-1990',collection:pdfDate('2026-10-20'),gaWeeks:17,gaDays:6,sex:null});
 const intakeId=await f.run(t=>registerIntake(t,f.store,{source:'UPLOAD',relativePath:null,originalName:`SYNTHETIC-note-${index}.pdf`,actorId:f.admin.id,jobId:null},bytes));
 await f.run(t=>parseIntake(t,f.store,intakeId,{maxBytes:10000000,acceptZip:true}));
 await f.run(t=>reviewBenchForResult(t,f.admin,c.attemptId,{revision:1,measurementsReviewed:true,reason:'SYNTHETIC legacy paper-only result evidence review'}));
 const done=await f.run(t=>confirmCompletion(t,f.admin,{idempotencyKey:randomUUID(),abnormalAcknowledged:false,items:[{intakeId,caseId:c.caseId,roundId:c.roundId,attemptId:c.attemptId}]}));
 expect(done.items[0].outcome).toBe('PendingCertification');
 return {c,id:done.items[0].versionId!};
}
const hasMaster=existsSync(path.resolve('.local/lab-owner-evidence/lab-combined-master.xlsx'));
it.skipIf(!hasMaster)('Lab note on an issued result: only after issue, Lab only; ANC gets the popup flag; edit, remove and history; append-only',async()=>{
 const f=await task3Fixture();try{
  const {c,id}=await pending(f,0),note=(body:string,user=f.u.staff)=>f.run(t=>saveResultNote(t,user,{caseId:c.caseId,roundId:c.roundId,body}));
  // Not issued yet ("รอส่ง HIS"): no note.
  await expect(note('SYNTHETIC note too early')).rejects.toMatchObject({code:'RESULT_NOTE_REQUIRES_ISSUED_RESULT'});
  await f.run(t=>certifyPending(t,f.u.certifier,id,false));
  // ANC may not write.
  await expect(note('SYNTHETIC from ANC',f.u.anc as never)).rejects.toMatchObject({code:'FORBIDDEN'});
  const added=await note('  SYNTHETIC กรุณาติดต่อห้องปฏิบัติการ\nก่อนแจ้งผล  ');
  expect(added).toMatchObject({changed:true,note:{body:'SYNTHETIC กรุณาติดต่อห้องปฏิบัติการ\nก่อนแจ้งผล'}});
  // ANC: popup flag and the note on the current round; cannot edit. Lab: no popup, can edit.
  const anc=await f.run(t=>ancCaseResults(t,f.u.anc,c.caseId)),cur=anc.rounds.find(r=>r.current)!;
  expect(anc).toMatchObject({notePopup:true,canEditNote:false});expect(cur.result).not.toBeNull();expect(cur.note?.body).toBe('SYNTHETIC กรุณาติดต่อห้องปฏิบัติการ\nก่อนแจ้งผล');
  expect(await f.run(t=>ancCaseResults(t,f.u.staff,c.caseId))).toMatchObject({notePopup:false,canEditNote:true});
  // Lab board: an issued row (whichever tab its HIS delivery puts it in) carries case, round and note.
  const tabs=await Promise.all((['ACTION','READY','SENT'] as const).map(tab=>f.run(t=>releaseQueue(t,f.u.staff,{store:f.store},{tab})))),sent={canNote:tabs[0].canNote,rows:tabs.flatMap(x=>x.rows)};
  expect(sent.canNote).toBe(true);
  expect(sent.rows.find(r=>r.versionId===id)).toMatchObject({caseId:c.caseId,roundId:c.roundId,note:{body:'SYNTHETIC กรุณาติดต่อห้องปฏิบัติการ\nก่อนแจ้งผล'}});
  // Same text again changes nothing; edit; remove (empty) leaves no note and no popup content.
  expect((await note('SYNTHETIC กรุณาติดต่อห้องปฏิบัติการ\nก่อนแจ้งผล')).changed).toBe(false);
  expect((await note('SYNTHETIC แก้ไขแล้ว')).note?.body).toBe('SYNTHETIC แก้ไขแล้ว');
  expect(await note('   ')).toMatchObject({changed:true,note:null});
  expect((await f.run(t=>ancCaseResults(t,f.u.anc,c.caseId))).rounds.find(r=>r.current)!.note).toBeNull();
  expect((await f.db.query<{body:string|null}>('SELECT body FROM result_note WHERE round_id=$1 ORDER BY sequence',[c.roundId])).rows.map(r=>r.body))
   .toEqual(['SYNTHETIC กรุณาติดต่อห้องปฏิบัติการ\nก่อนแจ้งผล','SYNTHETIC แก้ไขแล้ว',null]);
  expect((await f.db.query<{o:string}>("SELECT details->>'outcome' o FROM audit_chain WHERE action='RESULT_NOTE_SAVED' ORDER BY sequence")).rows.map(r=>r.o).sort()).toEqual(['ADDED','EDITED','REMOVED']);
  // Too long is refused; rows are never rewritten.
  await expect(note('x'.repeat(1001))).rejects.toThrow();
  await expect(f.db.query("UPDATE result_note SET body='x' WHERE round_id=$1",[c.roundId])).rejects.toThrow(/append-only/);
  await expect(f.db.query('DELETE FROM result_note WHERE round_id=$1',[c.roundId])).rejects.toThrow(/append-only/);
 }finally{await f.close();}
},600000);
