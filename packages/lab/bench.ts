import {authorize} from '../security/policy';
import {latestHalosDnbId} from './halos-dnb';
import {readFile} from 'node:fs/promises';
import {ownerTemplatePath} from './owner-templates';
import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {recordPhiAccess} from '../db/phi-access';
import {uuid,LabError,need,audit,type Staff} from './core';
import {batchDetail,type PlacementPayload} from './batch';
import {workbookWorkspace,type WorkbookDeps} from '../workbook/service';
import {deriveDilutionC1} from '../workbook/dilution';
import {calculateOwnerPooling,exportOwnerPoolingCsv,ownerDilution,ownerDilutionBasis,poolConcentrationOutOfRange,type PhysicalQc} from '../pooling/owner-master';
import {exportOwnerNifty,patientVendorValues,petDisplayName,type VendorRow,type VendorExportIssue,type VendorPatient} from '../sequencing/owner-export';
import {readPet} from '../inbound/process';
import type {RequestDraft} from '../p2/schema';
import {digest} from '../pooling/calculation';
import {repeatAttemptIds} from './repeat-slots';
import {niftyPatientEligible} from '../sequencing/owner-task-import';

/** Pool volumes depend on placement and QC, not unrelated Seq/QC2 form edits. */
export function qcSourceHash(slots:PlacementPayload['slots'],values:Record<string,unknown>){
 const source={slots,values:Object.fromEntries(Object.entries(values).filter(([k])=>/^slot\.\d+\.libraryQc$|^qc\.[123]\./.test(k)).sort(([a],[b])=>a.localeCompare(b)))};
 // Keep hashes of existing 16 pmol transfer records: a layout change must not
 // make sequencing replace the operator's saved membership with automatic rows.
 const amount=values['pool.amount']??16;return digest(amount===16?source:{...source,amount});
}

export async function benchSource(db:Queryable,user:Staff,batchId:string,deps:WorkbookDeps){
 const workbook=await workbookWorkspace(db,user,batchId,deps),batch=await batchDetail(db,user,batchId);
 const placements=(await db.query<{payload:PlacementPayload}>(`SELECT DISTINCT ON(t.sheet_number) p.payload FROM lab_placement_snapshot p JOIN lab_task_sheet t ON t.id=p.sheet_id WHERE t.batch_id=$1 ORDER BY t.sheet_number,p.revision DESC`,[batchId])).rows;
 const slots=placements.flatMap(p=>p.payload.slots).sort((a,b)=>a.slot-b.slot);
 // OWNER-LAB-031: a Task re-opened after printing makes its last snapshot obsolete until it is printed again.
 const reopened=batch.sheets.some(t=>t.state==='Amended'&&t.placement_revision>0);
 return {workbook,batch,slots,reopened};
}
export async function benchWorkspace(db:Queryable,user:Staff,batchId:string,deps:WorkbookDeps){
 const s=await benchSource(db,user,uuid.parse(batchId),deps);
 const actualPooling=(await db.query<{id:string;members:{slot:number;pooled:boolean;actualVolume?:number;reason?:string}[];note:string;current:boolean}>(`SELECT id,members,note,lab_actual_pooling_current(id) current FROM lab_actual_pooling WHERE batch_id=$1 AND note<>'AUTO_RECORDED_FROM_SAVED_TASK_AT_EXPORT' ORDER BY recorded_at DESC,id DESC LIMIT 1`,[batchId])).rows[0]??null;
 return {canNoCall:authorize(user,'attempt.noCall'),canRepeat:authorize(user,'repeat.order'),canRedraw:authorize(user,'redraw.order'),canOutLab:authorize(user,'batch.assign'),batchId,runLabel:s.batch.batch.runLabel,version:s.workbook.version,revision:s.workbook.draft?.revision??0,values:s.workbook.values,automaticKeys:Object.keys(s.workbook.automaticValues),sourceStale:s.workbook.sourceStale,finalized:s.slots.length===48&&!s.reopened,reopened:s.reopened,
  actualPooling,
  // Seq Task-G50 DNB ID (Owner 2026-11-14): read-only, from the newest HALOS Task export (null before the first export).
  halosDnbId:await latestHalosDnbId(db,batchId),
  slots:s.batch.slots.map(slot=>({attemptId:slot.assignment?.attemptId??null,caseId:slot.assignment?.caseId??null,roundId:slot.assignment?.roundId??null,attemptState:slot.assignment?.attemptState??null,outcomeStatus:slot.assignment?.outcomeStatus??null,overallOrdinal:slot.assignment?.overallOrdinal??null,attemptNumber:slot.assignment?.attemptNumber??null,exceptional:slot.assignment?.exceptional??false,repeatBadge:slot.assignment?.repeatBadge??null,slot:slot.slot,sheet:slot.sheet,kind:slot.controlLabel??(slot.assignment?'PATIENT':'EMPTY'),sampleId:slot.assignment?.printedSampleId??slot.controlCode??'',hisLn:slot.assignment?.hisLn??null,hn:slot.assignment?.hn??null,roundNumber:slot.assignment?.roundNumber??null})),
  seqFields:s.workbook.matrix.bindings.filter(f=>f.sheet==='Seq Task-G50').map(f=>({key:f.key,type:f.dataType,label:s.workbook.matrix.cells.find(c=>c.sheet===f.sheet&&c.cell===f.cell)?.text.replaceAll('☐','').trim()||f.source})),
  exports:(await db.query<{id:string;kind:string;source_sha256:string}>('SELECT id,kind,source_sha256,file_sha256,created_at,workbook_revision_id FROM lab_bench_export WHERE batch_id=$1 ORDER BY created_at DESC',[batchId])).rows.map(e=>({...e,current:e.kind==='POOL_CSV'?e.source_sha256===qcSourceHash(s.slots,s.workbook.values)&&!s.workbook.sourceStale:null}))};
}
export async function savedSource(db:Queryable,user:Staff,batchId:string,deps:WorkbookDeps){
 const s=await benchSource(db,user,batchId,deps);need(user,'qc.record');
 if(!s.workbook.draft||s.workbook.sourceStale)throw new LabError('TASK_CURRENT_DRAFT_REQUIRED',409);
 if(s.slots.length!==48||s.slots.some((slot,i)=>slot.slot!==i+1))throw new LabError('ALL_TASK_PLACEMENTS_REQUIRED',409);
 if(s.reopened)throw new LabError('TASK_PLACEMENT_REOPENED',409);
 return s;
}
export async function benchPooling(db:Queryable,user:Staff,batchId:string,deps:WorkbookDeps){
 const s=await savedSource(db,user,batchId,deps),values=deriveDilutionC1(s.workbook.values);
 for(let strip=1;strip<=3;strip++)for(const standard of ['standard1','standard2','standard2Concentration'])if(typeof values[`qc.${strip}.${standard}`]!=='number')throw new LabError('QC_NINE_STANDARDS_REQUIRED',422);
 const failed=await repeatAttemptIds(db,s.slots);
 const rows:PhysicalQc[]=s.slots.map(slot=>({slot:slot.slot,sampleId:slot.printedSampleId??slot.printedControlId??'',kind:slot.control==='positive'?'PC':slot.control==='negative'?'NC':slot.control==='blank'?'BLANK':slot.attemptId?(failed.has(slot.attemptId)?'REPEAT':'PATIENT'):'EMPTY',concentration:typeof values[`slot.${slot.slot}.libraryQc`]==='number'?String(values[`slot.${slot.slot}.libraryQc`]):null}));
 let calculation:ReturnType<typeof calculateOwnerPooling>;try{calculation=calculateOwnerPooling(deps.master,rows,String(values['pool.amount']??16));}catch(e){const [code,slot]=(e instanceof Error?e.message:'').split(':');throw new LabError(/^[A-Z][A-Z0-9_]+$/.test(code)?code:'POOL_CALCULATION_INVALID',422,slot&&/^\d+$/.test(slot)?{slot:Number(slot)}:undefined);}
 const concentration=values['pool.concentration'],c1=values['pool.dilutionC1'];
 let dilution:ReturnType<typeof ownerDilution>|null=null,dilutionError:string|null=null;
 if(typeof c1==='number')try{dilution=ownerDilution(deps.master,String(c1));}catch(e){dilutionError=e instanceof Error?e.message:'DILUTION_INVALID';}
 return {revision:s.workbook.draft!.revision,sourceSha256:qcSourceHash(s.slots,values),calculation,poolConcentration:typeof concentration==='number'?String(concentration):null,outOfRange:typeof concentration==='number'?poolConcentrationOutOfRange(String(concentration)):false,dilution,dilutionError,dilutionBasis:ownerDilutionBasis(deps.master)};
}
export async function benchExport(db:Queryable,user:Staff,input:unknown,deps:WorkbookDeps){
 const d=z.strictObject({batchId:uuid,revision:z.number().int().positive(),kind:z.enum(['POOL_CSV','NIFTY_XLSX'])}).parse(input),s=await savedSource(db,user,d.batchId,deps);
 if(s.workbook.draft!.revision!==d.revision)throw new LabError('TASK_DRAFT_VERSION_CONFLICT',409);
 let bytes:Buffer,mapping:unknown=[],sourceHash:string;
 if(d.kind==='POOL_CSV'){
  const template=ownerTemplatePath('NIPT_POOL_CSV_TEMPLATE');if(!template)throw new LabError('POOL_CSV_TEMPLATE_REQUIRED',409);
  const pool=await benchPooling(db,user,d.batchId,deps);bytes=exportOwnerPoolingCsv(await readFile(template),pool.calculation);sourceHash=pool.sourceSha256;
 }else{
  need(user,'handoff.create');
  const template=ownerTemplatePath('NIPT_NIFTY_XLSX_TEMPLATE');if(!template)throw new LabError('NIFTY_TEMPLATE_REQUIRED',409);
  const rows:VendorRow[]=[],issues:VendorExportIssue[]=[],repeating=await repeatAttemptIds(db,s.slots);
  for(const slot of s.slots){
   if(slot.control==='blank'||!slot.control&&!slot.attemptId)continue;
   if(!slot.control&&slot.attemptId&&repeating.has(slot.attemptId))continue; // failed/replaced by a Re-xxx: not sent to the vendor
   if(slot.control){rows.push({slot:slot.control==='positive'?1:25,kind:slot.control==='positive'?'PC':'NC',sampleId:slot.printedControlId!});continue;}
   const lineage=(await db.query<{attempt_number:number;overall_ordinal:number;repeat_order_id:string|null;previous_seq:boolean}>(`SELECT a.attempt_number,a.overall_ordinal,a.repeat_order_id,EXISTS(
    SELECT 1 FROM analytical_attempt prior JOIN lab_slot_assignment p ON p.attempt_id=prior.id
    WHERE prior.round_id=a.round_id AND p.batch_id<>$2 AND (
     EXISTS(SELECT 1 FROM task_workbook_revision w WHERE w.batch_id=p.batch_id AND NULLIF(btrim(w.values->>'seq.date'),'') IS NOT NULL AND NULLIF(btrim(w.values->>'seq.operator'),'') IS NOT NULL)
     OR EXISTS(SELECT 1 FROM p4c_sequencing_attempt q JOIN p4c_dnb_attempt d ON d.id=q.dnb_id WHERE d.batch_id=p.batch_id)
    )) previous_seq FROM analytical_attempt a WHERE a.id=$1`,[slot.attemptId,d.batchId])).rows[0];
   const issue=(problems:string[])=>issues.push({slot:slot.slot,sampleId:slot.printedSampleId??'',caseId:slot.caseId??null,problems});
   const problems:string[]=[];
   if(!lineage||!niftyPatientEligible({attemptNumber:lineage.attempt_number,repeatOrderId:lineage.repeat_order_id,previousSeqOnSameRound:lineage.previous_seq}))problems.push('ไม่พบหลักฐานลำดับการตรวจหรือคำสั่งตรวจซ้ำที่ถูกต้อง — กรุณาติดต่อผู้รับผิดชอบห้อง Lab');
   const source=(await db.query<{ln:string;hn:string;sha256:string|null;filename:string|null;draft:RequestDraft|null;doctor:string|null;edd:string|null;pregnancy:'Singleton'|'Twins'|null;eqa:boolean;eqa_name:string|null;eqa_dob:string|null;eqa_collection:string|null;received_at:Date|null}>(`SELECT l.ln,i.hn,f.sha256,f.filename,w.draft,COALESCE(d.name,ld.name) doctor,COALESCE(w.draft#>>'{pregnancy,edd}',lr.edd::text,(q.collection_date+(280-(q.ga_weeks*7+q.ga_days)))::text) edd,COALESCE(w.draft#>>'{pregnancy,type}',lr.pregnancy,q.pregnancy) pregnancy,
     (q.case_id IS NOT NULL) eqa,q.surname||'^^'||q.first_name eqa_name,q.dob::text eqa_dob,q.collection_date::text eqa_collection,r.received_at
    FROM specimen_round r JOIN case_ln l ON l.id=r.case_ln_id JOIN p2_case_identity i ON i.case_id=r.case_id LEFT JOIN eqa_case q ON q.round_id=r.id
    LEFT JOIN his_order o ON o.round_id=r.id LEFT JOIN his_inbound_file f ON f.id=o.inbound_file_id
    LEFT JOIN p2_workspace w ON w.round_id=r.id LEFT JOIN p2_doctor_version d ON d.id=(w.draft#>>'{ordering,doctorVersionId}')::uuid
    LEFT JOIN LATERAL (SELECT * FROM lab_operational_registration x WHERE x.case_id=r.case_id ORDER BY (x.round_id=r.id) DESC,x.created_at DESC LIMIT 1) lr ON true LEFT JOIN p2_doctor_version ld ON ld.id=lr.doctor_version_id WHERE r.id=$1 AND r.case_id=$2`,[slot.roundId,slot.caseId])).rows[0];
   if(!source?.edd)problems.push('ยังไม่ได้ระบุกำหนดคลอด (EDD)');
   if(!['Singleton','Twins'].includes(source?.pregnancy??''))problems.push('ยังไม่ได้ระบุประเภทครรภ์ (ครรภ์เดี่ยว/แฝด)');
   // EQA: the organizer's referral card supplies the identity printed into the vendor file; every other specimen still requires its PET.
   if(!source?.eqa&&(!source?.sha256||!source?.filename))problems.push('ไม่พบหลักฐาน PET ของตัวอย่าง — กรุณาติดต่อผู้รับผิดชอบการรับสิ่งส่งตรวจ');
   if(problems.length){issue(problems);continue;}
   let pet;
   try{pet=source.eqa?{ln:source.ln,hn:source.hn,name:source.eqa_name!,identity:'',dob:source.eqa_dob!,specimenAt:new Date(source.eqa_collection+'T12:00:00+07:00').toISOString(),receivedAt:new Date(source.received_at!).toISOString()}
    :await readPet(deps.store,source as typeof source&{sha256:string;filename:string});
   }catch{issue(['อ่านหรือยืนยันหลักฐานตัวอย่างไม่สำเร็จ — กรุณาติดต่อผู้ดูแลระบบ']);continue;}
   if(pet.ln!==source.ln||pet.hn!==source.hn||source.draft?.patient.syntheticName&&petDisplayName(source.draft?.patient.syntheticName)!==petDisplayName(pet.name)||source.draft?.patient.dob&&source.draft?.patient.dob!==pet.dob.slice(0,10)){issue(['ข้อมูลตัวตนในใบคำขอไม่ตรงกับ PET — กรุณาตรวจสอบเอกสารต้นทาง']);continue;}
   const row:VendorPatient={attemptId:slot.attemptId!,roundId:slot.roundId!,caseId:slot.caseId!,overallOrdinal:lineage.overall_ordinal,slot:slot.slot,kind:'PATIENT',sampleId:slot.printedSampleId!,ln:pet.ln,hn:pet.hn,name:pet.name,identity:pet.identity,dob:pet.dob.slice(0,10),collectionAt:pet.specimenAt,receivedAt:pet.receivedAt,edd:source.edd!,pregnancy:source.pregnancy as 'Singleton'|'Twins',doctor:source.doctor??''};
   try{patientVendorValues(row,rows.length+1);}catch(e){
    const code=e instanceof Error?e.message:'';
    const text:Record<string,string>={VENDOR_DATE_INVALID:'รูปแบบวันเกิดหรือกำหนดคลอด (EDD) ไม่ถูกต้อง',VENDOR_PET_TIMESTAMP_REQUIRED:'วันและเวลาเจาะเลือดหรือรับตัวอย่างไม่ถูกต้อง — กรุณาตรวจสอบ PET',VENDOR_SOURCE_DATES_INCONSISTENT:'วันเกิด วันเจาะเลือด วันรับตัวอย่าง หรือกำหนดคลอด (EDD) ไม่สอดคล้องกัน — กรุณาตรวจสอบเอกสารต้นทาง',VENDOR_MATCHED_IDENTITY_REQUIRED:'ข้อมูลตัวตนหรือรหัสตัวอย่างไม่ครบหรือไม่ถูกต้อง'};
    issue([text[code]??'ข้อมูลวันที่ของตัวอย่างไม่ถูกต้อง — กรุณาตรวจสอบเอกสารต้นทาง']);continue;
   }
   rows.push(row);
  }
  if(issues.length)throw new LabError('VENDOR_EXPORT_VALIDATION_FAILED',409,{issues});
  const exported=exportOwnerNifty(await readFile(template),rows);bytes=exported.bytes;mapping=exported.mapping;sourceHash=digest({revision:s.workbook.draft!.id,rows});
  await recordPhiAccess(db,user.id,s.slots.flatMap(slot=>slot.caseId?[slot.caseId]:[]),'CASE_DETAIL_VIEW');
 }
 const fileHash=await deps.store.put(bytes),row=(await db.query<{id:string}>('INSERT INTO lab_bench_export(batch_id,workbook_revision_id,kind,source_sha256,file_sha256,mapping,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[d.batchId,s.workbook.draft!.id,d.kind,sourceHash,fileHash,JSON.stringify(mapping),user.id])).rows[0];
 await audit(db,user,'LAB_BENCH_EXPORTED','lab_bench_export',row.id,{outcome:d.kind,version:d.revision});
 return {id:row.id,bytes,sha256:fileHash,kind:d.kind};
}
