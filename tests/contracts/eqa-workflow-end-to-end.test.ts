import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {task3Fixture,halosWorkbook,signerSetup,approveInterpretation,masters} from '../helpers/task3';
import {previewHalosImport,decideHalosImport} from '../../packages/readygen/halos-import';
import {finalizeReports,reportWorklist} from '../../packages/readygen/reports';
import {pdfText} from '../../packages/results/extract';
import {readEqaRegistry} from '../../packages/eqa/registry';
import {releaseQueue} from '../../packages/results/release-queue';
import {sendToHis} from '../../packages/results/send-his';
import {readVersionFile} from '../../packages/results/service';

// The whole EQA workflow as the Quality Control page drives it: registration (with receipt) -> Task List (Run) -> HALOS -> PDF report ->
// "ส่ง HIS" on the EQA board (certifies, sends nothing) -> the report is listed and downloadable in the EQA registry.
// The fixture reads the owner master workbook and report templates from .local (not in Git). A clean build worktree, as the deploy gate uses,
// does not have them: skip with a visible reason instead of failing the gate (same convention as result-note.test.ts).
const hasSources=existsSync(path.resolve('.local/lab-owner-evidence/lab-combined-master.xlsx'))&&existsSync(path.resolve('.local/task3-sources/singleton.docx'));
it.skipIf(!hasSources)('EQA: registered and placed in a Task List, its PDF is issued and certified, and the result appears in the EQA module',async()=>{
 const f=await task3Fixture([
  {ln:'9900099701',hn:'2654-1',pregnancy:'Singleton',sheet:1,eqa:{surname:'POLSON',firstName:'Tonya',dob:'1988-08-23'}},
  {ln:'9900099702',hn:'9900099972',pregnancy:'Singleton',sheet:2},
  {ln:'9900099703',hn:'2654-2',pregnancy:'Twins',sheet:3,eqa:{surname:'ESPOSITO',firstName:'Alessia',dob:'1985-02-21'}}]);
 try{
  const deps={store:f.store,templates:masters()};
  const [eqa,patient,twin]=f.cases,[pc,nc]=f.controls,user=f.u.certifier;
  const runLabel=(await f.db.query<{run_label:string}>('SELECT run_label FROM lab_batch WHERE id=$1',[f.batchId])).rows[0].run_label;
  const registry=async()=>(await f.run(t=>readEqaRegistry(t,user,{}))).rows.filter(r=>r.caseId===eqa.caseId);

  // The Task List Sample ID follows the pregnancy type typed at EQA registration: twins carry D, a singleton does not.
  expect(eqa.printed).toMatch(/^[0-9]{2}B[0-9]{9}-1$/);expect(twin.printed).toMatch(/^[0-9]{2}B[0-9]{9}D-1$/);
  // 1. In the EQA module after registration and Task List placement: LN Halos issued, Run shown, no report yet; the patient is not listed.
  const all=(await f.run(t=>readEqaRegistry(t,user,{}))).rows;
  expect(all.map(r=>r.caseId).sort()).toEqual([eqa.caseId,twin.caseId].sort());
  let rows=await registry();
  expect(rows[0]).toMatchObject({caseId:eqa.caseId,sampleRef:'2654-1',run:runLabel,versionId:null,versions:0});
  expect(rows[0].lnHalos).toMatch(/^[0-9]{2}B[0-9]{6}9[0-9]{2}$/);
  expect(rows[0].receivedAt).not.toBeNull();

  // 2. HALOS result of the Run, then the PDF report from the EQA report list (scope EQA lists the EQA row only).
  const bytes=halosWorkbook({result:[{sample:pc,t13:'TH13',t18:'TH18',t21:'TH21',sex:''},{sample:eqa.printed,ff:'12.4',gender:'Female'},{sample:patient.printed,ff:'9.6',gender:'Male'},{sample:twin.printed,gender:'Male',ff:'11.25'},{sample:nc,sex:''}],
   sampleinfo:f.cases.map(x=>({id:x.vendorId,fetus:x.pregnancy,ga:'17,6'}))});
  const imp=await f.run(t=>previewHalosImport(t,f.u.staff,f.store,{name:'Sample analysis data_S990000002_10242026.xlsx',bytes}));
  await f.run(t=>decideHalosImport(t,f.u.staff,{importId:imp.id,decision:'CONFIRM',expectedRowVersion:imp.rowVersion}));
  const eqaRow=imp.rows.find(r=>r.sheet==='result'&&r.sampleKey===eqa.printed)!.id;
  await signerSetup(f);
  await approveInterpretation(f,{interpretationApproved:true,singletonApprovedProduct:'HNZ0011',twinApprovedProduct:'HNZ0011',approvalReference:'SYNTHETIC-CLINICAL-APPROVAL-01'});
  const list=await f.run(t=>reportWorklist(t,user,deps,{scope:'EQA'})) as {rows:{rowId:string}[]};
  const twinRow=imp.rows.find(r=>r.sheet==='result'&&r.sampleKey===twin.printed)!.id;
  expect(list.rows.map(r=>r.rowId).sort()).toEqual([eqaRow,twinRow].sort());
  const patientList=await f.run(t=>reportWorklist(t,user,deps,{scope:'PATIENT'})) as {rows:{rowId:string}[]};
  expect(patientList.rows.map(r=>r.rowId)).not.toContain(eqaRow);
  // Before issuing, the Quality Control panel (PENDING) offers the EQA; after issuing it must not offer it again.
  const pending=async()=>(await f.run(t=>reportWorklist(t,user,deps,{status:'PENDING',scope:'EQA'}))).rows.map(r=>r.rowId);
  expect(await pending()).toContain(eqaRow);
  const fin=await f.run(t=>finalizeReports(t,user,deps,{idempotencyKey:randomUUID(),defaults:{reportedBy:f.u.staff.id,approvedBy:user.id},release:true,
   releaseConfirmations:{reportContentVerified:true,identityAndValuesMatchReport:true,disclosureReviewed:true,abnormalAcknowledged:true,benchMeasurementsReviewed:true},items:[{rowId:eqaRow}]}));
  expect(fin.items[0]).toMatchObject({outcome:'FINAL',versionState:'PendingCertification'});
  const versionId=fin.items[0].versionId!;
  expect(await pending()).not.toContain(eqaRow);
  // The PDF is readable straight away, with no approval step.
  const issued=await f.run(t=>readVersionFile(t,user,f.store,versionId));
  expect(issued.pdf).toBe(true);expect((await pdfText(issued.bytes)).text).toContain('2654-1');

  // 3. The EQA module shows the draft awaiting certification; the EQA board lists it in READY, the patient board does not.
  rows=await registry();
  expect(rows[0]).toMatchObject({versionId,versionState:'PendingCertification',certifiedAt:null,versions:1});
  const ready=await f.run(t=>releaseQueue(t,user,deps,{tab:'READY',scope:'EQA'}));
  const item=ready.rows.find(r=>r.versionId===versionId);expect(item).toBeDefined();
  expect((await f.run(t=>releaseQueue(t,user,deps,{tab:'READY',scope:'PATIENT'}))).rows.some(r=>r.versionId===versionId)).toBe(false);

  // 4. Quality Control no longer certifies EQA; the server path stays safe: even if it is certified, nothing goes to HIS.
  const sent=await f.run(t=>sendToHis(t,user,{idempotencyKey:randomUUID(),reviewConfirmed:true,abnormalAcknowledged:false,items:[{versionId,expectedRowVersion:item!.rowVersion!}]}));
  expect(sent.items[0]).toMatchObject({versionId,outcome:'CertifiedReleased'});
  expect((await f.db.query("SELECT 1 FROM job_outbox o JOIN result_release r ON r.id::text=o.payload->>'releaseId' WHERE r.version_id=$1",[versionId])).rows).toHaveLength(0);
  const done=await f.run(t=>releaseQueue(t,user,deps,{tab:'SENT',scope:'EQA'}));
  expect(done.rows.find(r=>r.versionId===versionId)?.hisDelivery?.code).toBe('NOT_APPLICABLE');

  // 5. The certified result is in the EQA module, and the PDF it links to (/api/p5/results/<id>/file) is the certified report of this specimen.
  rows=await registry();
  expect(rows[0]).toMatchObject({caseId:eqa.caseId,run:runLabel,versionId,versionState:'CertifiedReleased',versions:1});
  expect(rows[0].certifiedAt).not.toBeNull();
  const file=await f.run(t=>readVersionFile(t,user,f.store,versionId));
  expect(file.pdf).toBe(true);
  const text=(await pdfText(file.bytes)).text;
  expect(text).toContain('Tonya POLSON');expect(text).toContain('2654-1');expect(text).toContain(eqa.printed);
  // Search in the EQA module finds it by LN Halos and by the referral card number.
  expect((await f.run(t=>readEqaRegistry(t,user,{q:rows[0].lnHalos!}))).rows.map(r=>r.caseId)).toEqual([eqa.caseId]);
  expect((await f.run(t=>readEqaRegistry(t,user,{q:'2654-1',year:'2026'}))).rows.map(r=>r.caseId)).toEqual([eqa.caseId]);
 }finally{vi.unstubAllEnvs();await f.close();}
},900000);
