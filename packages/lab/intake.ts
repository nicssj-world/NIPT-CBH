import {z} from 'zod';
import {createHash} from 'node:crypto';
import type {Queryable} from '../db/connection';
import {lockLn} from '../db/registration';
import {buildTubeLabelsHtml} from './labels';
import {specimenDisplayCode} from './rules';
import {LabError,uuid,reasonText,need,assertSession,audit,caseEvent,attemptEvent,setAttemptState,attemptFacts,candidatePrintedId,caseVisible,bangkokToday,
 REDRAW_REASONS,REPEAT_REASONS,REPEAT_LEVELS,FAILURE_STAGES,type Staff} from './core';
import {isoDate} from '../domain/thai-date';
import {migrationOriginalIdentifiers} from '../migration/original-identifiers';
import {migrationRerunAttempts} from '../migration/rerun';

// The F1 queue read (rows, categories, paging) lives in ./worklist; re-exported so existing imports keep working.
export {labWorklist,labWorklistPage,worklistRow,WORKLIST_TABS,READY_SCAN_LIMIT} from './worklist';
export type {QueueCategory,WorklistAttempt,WorklistPage,WorklistTab} from './worklist';

const rejectionPhoto=z.strictObject({mime:z.enum(['image/png','image/jpeg','image/webp']),data:z.string().min(1).max(1400000).regex(/^[A-Za-z0-9+/]+={0,2}$/)});
function photoBytes(photo:z.infer<typeof rejectionPhoto>){
 const b=Buffer.from(photo.data,'base64');
 if(b.length<12||b.length>1048576||b.toString('base64')!==photo.data)throw new LabError('REJECTION_PHOTO_INVALID',422);
 const png=b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
 const jpg=b.subarray(0,3).equals(Buffer.from([255,216,255]));
 const webp=b.subarray(0,4).toString('ascii')==='RIFF'&&b.subarray(8,12).toString('ascii')==='WEBP';
 if(!(photo.mime==='image/png'&&png||photo.mime==='image/jpeg'&&jpg||photo.mime==='image/webp'&&webp))throw new LabError('REJECTION_PHOTO_INVALID',422);
 return b;
}
export async function acceptSpecimen(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 // Routine acceptance (Owner 2026-11-02) is ONE confirmation by the person who checked the patient and the tube: the press records who and when, and the
 // policy reference and the reason are system text, not typed. A rejection names a preset cause; free text is needed only for "other".
 const d=z.strictObject({roundId:uuid,condition:z.enum(['ACCEPTABLE','REJECTED']),reasonCode:z.enum(REJECT_CAUSES).optional(),note:z.string().trim().max(300).refine(s=>!/[\u0000-\u001f\u007f]/.test(s)).optional(),
  // older callers may still send these; they are accepted and ignored in favour of the system text
  identityChecked:z.boolean().optional(),labelChecked:z.boolean().optional(),criteriaReference:z.string().optional(),reason:z.string().optional(),photos:z.array(rejectionPhoto).max(4).optional()}).parse(input);
 if(d.condition!=='REJECTED'&&(d.photos?.length??0)>0)throw new LabError('REJECTION_PHOTO_REJECT_ONLY',422);
 if(d.condition==='REJECTED'&&!d.reasonCode)throw new LabError('REJECT_CAUSE_REQUIRED',422);
 if(d.reasonCode==='OTHER'&&!d.note)throw new LabError('REJECT_NOTE_REQUIRED',422);
 const r=await lockedRound(db,user,d.roundId);need(user,'round.receive','write',{unitId:r.unit_id??undefined,origin:r.registration_origin as 'ANC'});
 if(process.env.NIPT_MODE!=='operational')throw new LabError('OPERATIONAL_MODE_REQUIRED',409);
 // The round is locked: check-then-insert cannot race. A second press (double submit, another tab) answers with the acceptance that already exists.
 const last=(await db.query<{id:string;condition:string}>('SELECT id,condition FROM specimen_acceptance WHERE round_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1',[r.id])).rows[0];
 if(last&&last.condition===d.condition&&d.condition==='ACCEPTABLE')return {id:last.id,condition:d.condition,duplicate:true as const};
 if(d.condition==='ACCEPTABLE'){
  // A patient-identity or LN conflict is never accepted by a routine confirmation: it has to be resolved (or the specimen rejected) first.
  const open=(await db.query<{n:string}>("SELECT count(*)::text n FROM his_intake_issue WHERE case_id=$1 AND state IN ('Open','Proposed')",[r.case_id])).rows[0].n;
  if(Number(open)>0)throw new LabError('IDENTITY_ISSUE_OPEN',409);
  const ln=(await db.query<{verification:string|null;received_source:string|null}>('SELECT l.verification,s.received_source FROM specimen_round s JOIN case_ln l ON l.id=s.case_ln_id WHERE s.id=$1',[r.id])).rows[0];
  if(ln?.received_source==='HIS_PET_RECEIPT'&&ln.verification!=='VERIFIED_BY_PET')throw new LabError('LN_NOT_VERIFIED',409);
 }
 const label=d.reasonCode?REJECT_LABELS[d.reasonCode]:'';
 const reason=d.condition==='ACCEPTABLE'?'ACCEPTED_ROUTINE_CHECK: confirmed by the person who checked patient and tube':`REJECTED: ${d.reasonCode} ${label}${d.note?' - '+d.note:''}`.slice(0,500);
 const id=(await db.query<{id:string}>('INSERT INTO specimen_acceptance(round_id,identity_checked,label_checked,condition,criteria_reference,reason,actor_id) VALUES($1,true,true,$2,$3,$4,$5) RETURNING id',[r.id,d.condition,ACCEPTANCE_POLICY_REFERENCE,reason,user.id])).rows[0].id;
 if(d.condition==='REJECTED'){
  for(const [index,photo] of (d.photos??[]).entries()){
   const bytes=photoBytes(photo);
   const digest=createHash('sha256').update(bytes).digest('hex');
   await db.query('INSERT INTO specimen_rejection_evidence(acceptance_id,sequence,media_type,content,sha256,actor_id) VALUES($1,$2,$3,$4,$5,$6)',[id,index+1,photo.mime,bytes,digest,user.id]);
  }
 }
 await audit(db,user,'SPECIMEN_ACCEPTANCE_RECORDED','specimen_acceptance',id,{outcome:d.condition,...(d.reasonCode?{reasonCode:d.reasonCode}:{}),photoCount:d.photos?.length??0});return {id,condition:d.condition,duplicate:false as const,photoCount:d.photos?.length??0};
}
/** The acceptance policy the system applies (a reference, not typed per specimen) and the preset rejection causes. */
const ACCEPTANCE_POLICY_REFERENCE='POLICY:SPECIMEN_ACCEPTANCE_ROUTINE_V1';
const REJECT_CAUSES=['PATIENT_DATA_MISMATCH','TUBE_LABEL_MISMATCH','TUBE_UNSUITABLE','VOLUME_INSUFFICIENT','WRONG_SPECIMEN_TYPE','OTHER'] as const;
const REJECT_LABELS:Record<typeof REJECT_CAUSES[number],string>={PATIENT_DATA_MISMATCH:'patient data does not match',TUBE_LABEL_MISMATCH:'tube label does not match',TUBE_UNSUITABLE:'tube or specimen unsuitable',VOLUME_INSUFFICIENT:'volume insufficient',WRONG_SPECIMEN_TYPE:'wrong specimen type',OTHER:'other'};

/** F1 queues (Plan §12.9 "คิวในหน้าจอ Lab"). S1 enters from the matched HIS PET receipt only; there is no second S1 receipt here. */
async function lockedRound(db:Queryable,user:Staff,roundId:string){
 const r=(await db.query<{id:string;case_id:string;round_number:number;state:string;received_at:Date|null;collection_date:string|null;case_ln_id:string;ln:string;current_round_id:string;registration_origin:string;unit_id:string|null;redraw_request_id:string|null}>(
  `SELECT r.id,r.case_id,r.round_number,r.state,r.received_at,r.collection_date::text,r.case_ln_id,l.ln,c.current_round_id,c.registration_origin,(SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=c.id ORDER BY s.unit_id LIMIT 1) unit_id,r.redraw_request_id
   FROM specimen_round r JOIN nipt_case c ON c.id=r.case_id JOIN case_ln l ON l.id=r.case_ln_id WHERE r.id=$1`,[uuid.parse(roundId)])).rows[0];
 if(!r||!caseVisible(user,r))throw new LabError('NOT_FOUND',404);
 await lockLn(db,r.ln);await db.query('SELECT id FROM nipt_case WHERE id=$1 FOR UPDATE',[r.case_id]);
 return (await db.query<typeof r>(`SELECT r.id,r.case_id,r.round_number,r.state,r.received_at,r.collection_date::text,r.case_ln_id,$2::text ln,c.current_round_id,c.registration_origin,$3::uuid unit_id,r.redraw_request_id FROM specimen_round r JOIN nipt_case c ON c.id=r.case_id WHERE r.id=$1 FOR UPDATE OF r`,[r.id,r.ln,r.unit_id])).rows[0];
}
const lnHalosOf=async(db:Queryable,roundId:string)=>(await db.query<{ln_halos:string}>('SELECT ln_halos FROM specimen_lab_number WHERE round_id=$1',[roundId])).rows[0]?.ln_halos??null;

/**
 * S2+ physical receipt in NIPT (LD-04, §4.2 R4, §12.6.2 ข้อ 3). The receipt update fires the LN Halos issuer in the same transaction.
 * A repeated or retried call for an already-received round returns the existing number (duplicate=true) and never issues another.
 */
export async function receiveRedraw(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 const d=z.strictObject({roundId:uuid,identityChecked:z.literal(true),labelChecked:z.literal(true),condition:z.enum(['ACCEPTABLE','PROBLEM_NOTED']),conditionNote:reasonText.optional(),collectionDate:isoDate}).refine(v=>v.condition==='ACCEPTABLE'||v.conditionNote!==undefined,{path:['conditionNote'],message:'NOTE_REQUIRED'}).parse(input);
 const r=await lockedRound(db,user,d.roundId);need(user,'round.receive','write',{unitId:r.unit_id??undefined,origin:r.registration_origin as 'ANC'});
 if(r.round_number<2)throw new LabError('S1_RECEIVED_IN_HIS_ONLY',409);
 if(r.received_at){const code=await lnHalosOf(db,r.id);await audit(db,user,'LAB_S2_RECEIPT_DUPLICATE','specimen_round',r.id,{outcome:'DUPLICATE'});return {duplicate:true,lnHalos:code,roundNumber:r.round_number};}
 if(process.env.NIPT_MODE==='operational'||r.round_number>=3)throw new LabError('REDRAW_REQUIRES_NEW_HIS_PET',409);
 if(r.state!=='Expected'||r.current_round_id!==r.id)throw new LabError('ROUND_NOT_EXPECTED',409);
 if(d.collectionDate>bangkokToday())throw new LabError('COLLECTION_DATE_FUTURE',422);
 const previous=(await db.query<{d:string|null}>('SELECT max(collection_date)::text d FROM specimen_round WHERE case_id=$1 AND round_number<$2',[r.case_id,r.round_number])).rows[0]?.d;
 if(previous&&d.collectionDate<previous)throw new LabError('COLLECTION_DATE_BEFORE_PREVIOUS_ROUND',422);
 const check={identity:true,label:true,condition:d.condition,...(d.conditionNote?{conditionNote:d.conditionNote}:{}),acceptancePolicy:'OD01_PENDING'};
 await db.query("UPDATE specimen_round SET state='ReceivedInNIPT',received_source='NIPT_LOCAL_RECEIPT',received_at=now(),received_by=$2,receipt_check=$3,collection_date=$4 WHERE id=$1",[r.id,user.id,JSON.stringify(check),d.collectionDate]);
 if(r.redraw_request_id)await db.query("UPDATE redraw_request SET state='Completed',closed_by=$2,closed_at=now(),close_reason='RECEIVED_IN_NIPT' WHERE id=$1 AND state='Requested'",[r.redraw_request_id,user.id]);
 const code=await lnHalosOf(db,r.id);if(!code)throw new LabError('LN_HALOS_NOT_ISSUED',500);
 await caseEvent(db,user,r.case_id,'NIPT_LOCAL_RECEIPT',{roundNumber:r.round_number,condition:d.condition});
 await audit(db,user,'LAB_S2_RECEIVED','specimen_round',r.id,{outcome:'LN_HALOS_ISSUED',count:r.round_number});
 return {duplicate:false,lnHalos:code,roundNumber:r.round_number};
}

/** Rounds received before migration 010 have no LN Halos; the same receipt-bound issuer is invoked once, audited, never at registration. */
export async function recoverLnHalos(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);const d=z.strictObject({roundId:uuid,reason:reasonText}).parse(input);
 const r=await lockedRound(db,user,d.roundId);need(user,'round.receive','write',{unitId:r.unit_id??undefined,origin:r.registration_origin as 'ANC'});
 if(!r.received_at)throw new LabError('LN_HALOS_REQUIRES_RECEIPT',409);
 const before=await lnHalosOf(db,r.id);
 const code=(await db.query<{c:string}>("SELECT p4_ensure_ln_halos($1,'RECEIPT_RECOVERY') c",[r.id])).rows[0].c;
 if(!before){await caseEvent(db,user,r.case_id,'LN_HALOS_RECOVERED',{roundNumber:r.round_number,reason:d.reason});await audit(db,user,'LAB_LN_HALOS_RECOVERED','specimen_round',r.id,{outcome:'ISSUED'});}
 return {lnHalos:code,duplicate:before!==null};
}

async function lockedAttempt(db:Queryable,user:Staff,attemptId:string){
 const rows=await attemptFacts(db,'a.id=$1',[uuid.parse(attemptId)]);const r=rows[0];
 if(!r||!caseVisible(user,r))throw new LabError('NOT_FOUND',404);
 await lockLn(db,r.ln);await db.query('SELECT id FROM nipt_case WHERE id=$1 FOR UPDATE',[r.case_id]);await db.query('SELECT id FROM analytical_attempt WHERE id=$1 FOR UPDATE',[r.attempt_id]);
 return (await attemptFacts(db,'a.id=$1',[r.attempt_id]))[0];
}

/** Deliberate operator failure disposition; values alone never create a failure. */
export async function confirmFailure(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 const d=z.strictObject({attemptId:uuid,stage:z.enum(FAILURE_STAGES),confirmed:z.literal(true),note:reasonText}).parse(input);
 const a=await lockedAttempt(db,user,d.attemptId);need(user,'qc.record');
 if(a.no_call_selected||a.current_round_id!==a.round_id||!a.previously_finalized||!a.slot_batch_id||!['Assigned','InProgress'].includes(a.attempt_state))throw new LabError('FAILURE_REQUIRES_LOCKED_EXECUTED_ATTEMPT',409);
 const revision=(await db.query<{id:string;source_sha256:string;values:Record<string,unknown>}>('SELECT id,source_sha256,values FROM task_workbook_revision WHERE batch_id=$1 ORDER BY revision DESC LIMIT 1',[a.slot_batch_id])).rows[0];
 const values=revision?.values??{};
 const keys=d.stage==='QC1'?[`slot.${a.slot_number}.libraryQc`]:d.stage==='QC2'?['pool.concentration']:d.stage==='QC3'?['seq.dnbConcentration']:d.stage==='QC4'?['seq.q30','seq.loadedDnb','seq.bic','seq.fit']:['seq.date','seq.operator'];
 const present=(k:string)=>values[k]!==undefined&&values[k]!==null&&values[k]!=='';
 const recorded=!!revision&&(d.stage==='QC4'?keys.some(present):keys.every(present));
 // ABNORMAL_RESULT (Owner 2026-11-17: "ทำเหมือน Re-xxx"): no evidence check. The abnormal row is cut from the HALOS file before import and
 // no report is made until the repeat, so there is nothing to look for; the person's choice in the Action Center is the record.
 if(d.stage!=='ABNORMAL_RESULT'&&!recorded)throw new LabError('FAILED_STAGE_EVIDENCE_REQUIRED',409);
 const source={revisionId:revision?.id??null};
 if(a.attempt_state==='Assigned')await setAttemptState(db,user,{id:a.attempt_id,case_id:a.case_id,state:'Assigned'},'InProgress',{batchId:a.slot_batch_id,...source});
 await setAttemptState(db,user,{id:a.attempt_id,case_id:a.case_id,state:'InProgress'},'QcFailed',{stage:d.stage,reason:d.note,...source},{qcFailedStage:d.stage});
 // The failed child closes its repeat order, as the QC1 record path does; an open order would otherwise block No Call and a next repeat.
 if(a.repeat_order_id)await db.query("UPDATE repeat_work_order SET state='RepeatFailed',closed_by=$2,closed_at=now(),close_reason=$3 WHERE id=$1 AND state='RepeatInProgress'",[a.repeat_order_id,user.id,`CHILD_${d.stage}_FAILED`]);
 await attemptEvent(db,user,{attemptId:a.attempt_id,caseId:a.case_id,type:'FAILURE_CONFIRMED',stage:d.stage,reason:d.note,details:{batchId:a.slot_batch_id,slot:a.slot_number,roundId:a.round_id,...source,sourceSha256:revision?.source_sha256??null}});
 await audit(db,user,'LAB_FAILURE_CONFIRMED','analytical_attempt',a.attempt_id,{outcome:d.stage});
 return {attemptId:a.attempt_id,status:a.overall_ordinal>=4?'รอพิจารณาหลังครบ 4 ครั้ง':'QcFailed'};
}

/** No clinical PDF, QC acceptance, release or outbound job is produced here. */
export async function noCall(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);const d=z.strictObject({attemptId:uuid,note:reasonText.optional()}).parse(input);
 const a=await lockedAttempt(db,user,d.attemptId);need(user,'attempt.noCall');
 const latest=(await db.query<{id:string}>('SELECT id FROM analytical_attempt WHERE case_id=$1 ORDER BY overall_ordinal DESC LIMIT 1',[a.case_id])).rows[0];
 if(a.current_round_id!==a.round_id||latest?.id!==a.attempt_id||a.overall_ordinal<4||a.attempt_state!=='QcFailed')throw new LabError('NO_CALL_REQUIRES_CONFIRMED_FAILURE_AFTER_FOUR',409);
 if(!a.no_call_selected){
  await attemptEvent(db,user,{attemptId:a.attempt_id,caseId:a.case_id,type:'NO_CALL_SELECTED',reason:d.note??'OWNER_TASK1_NO_CALL_SELECTED',details:{roundId:a.round_id,overallOrdinal:a.overall_ordinal}});
  await caseEvent(db,user,a.case_id,'LAB_NO_CALL_AWAITING_EXTERNAL_PDF',{attemptId:a.attempt_id,roundId:a.round_id});
  await audit(db,user,'LAB_NO_CALL_SELECTED','analytical_attempt',a.attempt_id,{outcome:'AWAITING_EXTERNAL_PDF'});
 }
 return {attemptId:a.attempt_id,status:'รอรับ PDF No Call'};
}

/** Repeat (LD-06, §4.3, §12.6.1): same specimen round; a child attempt with lineage, no new specimen, no HIS action. */
export async function orderRepeat(db:Queryable,user:Staff,input:unknown,internal:{abnormalAnalysed?:true}={}){
 await assertSession(db,user);const d=z.strictObject({attemptId:uuid,level:z.enum(REPEAT_LEVELS),reasonCode:z.enum(REPEAT_REASONS),note:reasonText}).parse(input);
 const a=await lockedAttempt(db,user,d.attemptId);need(user,'repeat.order','write',{unitId:a.unit_id??undefined,origin:a.registration_origin});
 if(a.no_call_selected)throw new LabError('NO_CALL_AWAITING_EXTERNAL_PDF',409);
 const historicalRerun=a.attempt_state==='Ready'&&(await migrationRerunAttempts(db,[a.attempt_id])).has(a.attempt_id);
 // An analysed attempt (FinalQcAccepted) comes here only through actionCenter's abnormal-result path, which has checked that nothing was sent.
 const abnormalAnalysed=internal.abnormalAnalysed===true&&a.attempt_state==='FinalQcAccepted';
 if(!historicalRerun&&!abnormalAnalysed&&!['QcFailed','Stopped','BatchCancelled'].includes(a.attempt_state))throw new LabError('REPEAT_REQUIRES_FAILED_OR_STOPPED_ATTEMPT',409);
 if(a.overall_ordinal===4&&a.attempt_state!=='QcFailed'&&!abnormalAnalysed)throw new LabError('FOURTH_ATTEMPT_FAILURE_NOT_CONFIRMED',409);
 // Owner 2026-11-13: the first round may be repeated up to attempt -3 (Re-Library/Re-Extraction twice); after that only Re-Sampling.
 if(a.round_number===1&&a.attempt_number>=3)throw new LabError('RESAMPLING_REQUIRED_AFTER_S1_REPEAT',409);
 if(a.current_round_id!==a.round_id||!['ReceivedInHIS','ReceivedInNIPT'].includes(a.round_state))throw new LabError('REPEAT_REQUIRES_CURRENT_RECEIVED_ROUND',409);
 if(a.repeat_order_id&&a.repeat_state==='RepeatInProgress')await db.query("UPDATE repeat_work_order SET state='RepeatFailed',closed_by=$2,closed_at=now(),close_reason=$3 WHERE id=$1",[a.repeat_order_id,user.id,'CHILD_'+a.attempt_state.toUpperCase()]);
 const order=(await db.query<{id:string}>("INSERT INTO repeat_work_order(case_id,round_id,reason_code,state,parent_attempt_id,level,note,requested_by) VALUES($1,$2,$3,'RepeatPendingBatch',$4,$5,$6,$7) RETURNING id",[a.case_id,a.round_id,d.reasonCode,a.attempt_id,d.level,d.note,user.id])).rows[0].id;
 const n=(await db.query<{n:number}>('SELECT max(attempt_number)+1 n FROM analytical_attempt WHERE round_id=$1',[a.round_id])).rows[0].n;
 const child=(await db.query<{id:string}>("INSERT INTO analytical_attempt(case_id,round_id,attempt_number,repeat_order_id,state) VALUES($1,$2,$3,$4,'Ready') RETURNING id",[a.case_id,a.round_id,n,order])).rows[0].id;
 await setAttemptState(db,user,{id:a.attempt_id,case_id:a.case_id,state:a.attempt_state},'Superseded',{repeatOrderId:order,childAttemptId:child},abnormalAnalysed?{qcFailedStage:'ABNORMAL_RESULT'}:{});
 await attemptEvent(db,user,{attemptId:child,caseId:a.case_id,type:'REPEAT_ORDERED',reason:d.note,details:{parentAttemptId:a.attempt_id,level:d.level,reasonCode:d.reasonCode}});
 await caseEvent(db,user,a.case_id,'LAB_REPEAT_ORDERED',{roundNumber:a.round_number,level:d.level,reasonCode:d.reasonCode,attemptNumber:n});
 await audit(db,user,'LAB_REPEAT_ORDERED','repeat_work_order',order,{reasonCode:d.reasonCode,outcome:d.level});
 const fresh=(await attemptFacts(db,'a.id=$1',[child]))[0];
 return {repeatOrderId:order,attemptId:child,attemptNumber:n,printedSampleId:candidatePrintedId(fresh).id,printedIdStatus:candidatePrintedId(fresh).status};
}

/** ส่ง OUT LAB from the Action Center (Owner 2026-12-25): our attempt is superseded like a Re-Library (its HALOS result is never reported) and a new
 *  attempt of the same round is created already marked ส่ง OUT LAB; the outside PDF is the only result. Its repeat order (level OUT_LAB) is closed at
 *  once, so no repeat stays open. Not bound by the S1 repeat limit: nothing more is done in our lab. Called only from actionCenter. */
async function orderOutLabAttempt(db:Queryable,user:Staff,d:{attemptId:string;reasonCode:string;note:string},abnormalAnalysed:boolean){
 const a=await lockedAttempt(db,user,d.attemptId);
 if(a.no_call_selected)throw new LabError('NO_CALL_AWAITING_EXTERNAL_PDF',409);
 if(a.registration_origin==='HISTORICAL'||(await db.query('SELECT 1 FROM eqa_case WHERE case_id=$1',[a.case_id])).rows.length)throw new LabError('OUT_LAB_NOT_ALLOWED_FOR_CASE',409);
 const analysed=abnormalAnalysed&&a.attempt_state==='FinalQcAccepted';
 if(!analysed&&!['QcFailed','Stopped','BatchCancelled'].includes(a.attempt_state))throw new LabError('OUT_LAB_ACTION_REQUIRES_LAB_WORK',409);
 if(a.current_round_id!==a.round_id||!['ReceivedInHIS','ReceivedInNIPT'].includes(a.round_state))throw new LabError('REPEAT_REQUIRES_CURRENT_RECEIVED_ROUND',409);
 if(a.repeat_order_id&&a.repeat_state==='RepeatInProgress')await db.query("UPDATE repeat_work_order SET state='RepeatFailed',closed_by=$2,closed_at=now(),close_reason=$3 WHERE id=$1",[a.repeat_order_id,user.id,'CHILD_'+a.attempt_state.toUpperCase()]);
 const order=(await db.query<{id:string}>("INSERT INTO repeat_work_order(case_id,round_id,reason_code,state,parent_attempt_id,level,note,requested_by,closed_by,closed_at,close_reason) VALUES($1,$2,$3,'Completed',$4,'OUT_LAB',$5,$6,$6,now(),'OUT_LAB')RETURNING id",[a.case_id,a.round_id,d.reasonCode,a.attempt_id,d.note,user.id])).rows[0].id;
 const n=(await db.query<{n:number}>('SELECT max(attempt_number)+1 n FROM analytical_attempt WHERE round_id=$1',[a.round_id])).rows[0].n;
 const child=(await db.query<{id:string}>("INSERT INTO analytical_attempt(case_id,round_id,attempt_number,repeat_order_id,state) VALUES($1,$2,$3,$4,'Ready') RETURNING id",[a.case_id,a.round_id,n,order])).rows[0].id;
 await setAttemptState(db,user,{id:a.attempt_id,case_id:a.case_id,state:a.attempt_state},'Superseded',{repeatOrderId:order,childAttemptId:child,reason:'OUT_LAB'},analysed?{qcFailedStage:'ABNORMAL_RESULT'}:{});
 await setAttemptState(db,user,{id:child,case_id:a.case_id,state:'Ready'},'SentOutLab',{reason:'OUT_LAB',parentAttemptId:a.attempt_id});
 await attemptEvent(db,user,{attemptId:child,caseId:a.case_id,type:'OUT_LAB_SET',reason:'ส่งตรวจที่แล็บภายนอก (ส่ง OUT LAB จาก Action Center)',details:{parentAttemptId:a.attempt_id,reasonCode:d.reasonCode,note:d.note}});
 await audit(db,user,'LAB_OUT_LAB_SET','analytical_attempt',child,{reasonCode:d.reasonCode,count:n});
 return {attemptId:child,attemptNumber:n};
}

/** "ยกเลิกคำสั่งตรวจซ้ำ" (Owner 2026-11-17): a repeat ordered by mistake is removed as if never ordered, while its new attempt is not on a
 *  Task List yet; the earlier attempt goes back to the state it had before that action (migration 230 decides and refuses everything else). */
export async function cancelRepeat(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);const d=z.strictObject({attemptId:uuid,note:z.string().trim().max(500).optional()}).parse(input);
 const a=await lockedAttempt(db,user,d.attemptId);need(user,'repeat.order','write',{unitId:a.unit_id??undefined,origin:a.registration_origin});
 if(!a.repeat_order_id)throw new LabError('REPEAT_UNDO_NOT_A_REPEAT',409);
 const r=(await db.query<{r:{parentAttemptId:string;restoredState:string;level:string;reasonCode:string;attemptNumber:number}}>('SELECT lab_repeat_undo($1) r',[a.attempt_id])).rows[0].r;
 await caseEvent(db,user,a.case_id,'LAB_REPEAT_CANCELLED',{roundNumber:a.round_number,attemptNumber:r.attemptNumber,level:r.level,reasonCode:r.reasonCode,restoredState:r.restoredState,...(d.note?{note:d.note}:{})});
 await audit(db,user,'LAB_REPEAT_CANCELLED','analytical_attempt',r.parentAttemptId,{outcome:r.level,reasonCode:r.reasonCode,previousState:'Superseded',resultingState:r.restoredState,count:r.attemptNumber});
 return {parentAttemptId:r.parentAttemptId,restoredState:r.restoredState};
}

/** Redraw (LD-01..05, §4.2 R1): new specimen round under the same case and HIS LN; nothing is written to HIS. */
export async function orderRedraw(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);const d=z.strictObject({caseId:uuid,reasonCode:z.enum(REDRAW_REASONS),note:reasonText}).parse(input);
 const head=(await db.query<{current_round_id:string}>('SELECT current_round_id FROM nipt_case WHERE id=$1',[d.caseId])).rows[0];if(!head)throw new LabError('NOT_FOUND',404);
 const r=await lockedRound(db,user,head.current_round_id);need(user,'redraw.order','write',{unitId:r.unit_id??undefined,origin:r.registration_origin as 'ANC'});
 if(r.current_round_id!==r.id||!['ReceivedInHIS','ReceivedInNIPT'].includes(r.state))throw new LabError('REDRAW_REQUIRES_RECEIVED_CURRENT_ROUND',409);
 const latest=(await attemptFacts(db,'a.round_id=$1 ORDER BY a.attempt_number DESC LIMIT 1',[r.id]))[0];
 if(latest?.no_call_selected)throw new LabError('NO_CALL_AWAITING_EXTERNAL_PDF',409);
 const request=(await db.query<{id:string}>("INSERT INTO redraw_request(case_id,source_round_id,reason_code,note,requested_by,prior_round_state) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",[r.case_id,r.id,d.reasonCode,d.note,user.id,r.state])).rows[0].id;
 const live=await attemptFacts(db,"a.round_id=$1 AND a.state IN ('Ready','Assigned','InProgress','SentOutLab')",[r.id]); // ส่ง OUT LAB: the sample at the outside lab is stopped too
 for(const a of live){
  if(a.slot_batch_id&&['Draft','PlanChecked','Amended'].includes(a.sheet_state??'')){await db.query("UPDATE lab_slot_assignment SET removed_at=now(),removed_by=$2,removed_reason='REDRAW_ORDERED' WHERE attempt_id=$1 AND removed_at IS NULL",[a.attempt_id,user.id]);await bumpSheet(db,a.slot_batch_id,a.slot_number!);}
  else if(a.slot_batch_id){for(const stage of ['TRANSFER','QC1'])await db.query("INSERT INTO lab_slot_disposition(batch_id,slot_number,stage,disposition,reason_code,note,proposed_by) VALUES($1,$2,$3,'STOPPED','REDRAW_ORDERED',$4,$5) ON CONFLICT DO NOTHING",[a.slot_batch_id,a.slot_number,stage,'คำสั่งเก็บตัวอย่างใหม่ — '+d.note,user.id]);}
  await setAttemptState(db,user,{id:a.attempt_id,case_id:a.case_id,state:a.attempt_state},'Stopped',{redrawRequestId:request});
 }
 await db.query("UPDATE repeat_work_order SET state='Cancelled',closed_by=$2,closed_at=now(),close_reason='REDRAW_ORDERED' WHERE round_id=$1 AND state IN ('RepeatRequested','RepeatPendingBatch')",[r.id,user.id]);
 await db.query("UPDATE repeat_work_order SET state='RepeatFailed',closed_by=$2,closed_at=now(),close_reason='REDRAW_ORDERED' WHERE round_id=$1 AND state='RepeatInProgress'",[r.id,user.id]);
 await db.query("UPDATE specimen_round SET state='RedrawRequested' WHERE id=$1",[r.id]);
 const next=(await db.query<{id:string}>('INSERT INTO specimen_round(case_id,case_ln_id,round_number,redraw_request_id) VALUES($1,$2,$3,$4) RETURNING id',[r.case_id,r.case_ln_id,r.round_number+1,request])).rows[0].id;
 await db.query('UPDATE nipt_case SET current_round_id=$2 WHERE id=$1',[r.case_id,next]);
 await caseEvent(db,user,r.case_id,'LAB_REDRAW_ORDERED',{fromRound:r.round_number,toRound:r.round_number+1,reasonCode:d.reasonCode,stoppedAttempts:live.length});
 await audit(db,user,'LAB_REDRAW_ORDERED','redraw_request',request,{reasonCode:d.reasonCode,count:live.length});
 return {redrawRequestId:request,newRoundId:next,newRoundNumber:r.round_number+1,stoppedAttempts:live.length};
}

/** §5.12 cancel of a wrongly-ordered redraw, only before the new round is physically received. Stopped attempts are not resumed silently. */
export async function cancelRedraw(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);const d=z.strictObject({caseId:uuid,reason:reasonText}).parse(input);
 const head=(await db.query<{current_round_id:string}>('SELECT current_round_id FROM nipt_case WHERE id=$1',[d.caseId])).rows[0];if(!head)throw new LabError('NOT_FOUND',404);
 const r=await lockedRound(db,user,head.current_round_id);need(user,'redraw.cancel','write',{unitId:r.unit_id??undefined,origin:r.registration_origin as 'ANC'});
 if(r.round_number<2||r.state!=='Expected'||!r.redraw_request_id)throw new LabError('REDRAW_CANCEL_ONLY_BEFORE_RECEIPT',409);
 const q=(await db.query<{source_round_id:string;prior_round_state:string}>("SELECT source_round_id,prior_round_state FROM redraw_request WHERE id=$1 AND state='Requested' FOR UPDATE",[r.redraw_request_id])).rows[0];if(!q)throw new LabError('REDRAW_NOT_ACTIVE',409);
 await db.query("UPDATE specimen_round SET state='Cancelled' WHERE id=$1",[r.id]);
 await db.query("UPDATE redraw_request SET state='Cancelled',closed_by=$2,closed_at=now(),close_reason=$3 WHERE id=$1",[r.redraw_request_id,user.id,d.reason]);
 await db.query('UPDATE specimen_round SET state=$2 WHERE id=$1',[q.source_round_id,q.prior_round_state]);
 await db.query('UPDATE nipt_case SET current_round_id=$2 WHERE id=$1',[r.case_id,q.source_round_id]);
 const stopped=(await db.query<{id:string}>("UPDATE analytical_attempt a SET resume_decision_required=true WHERE a.round_id=$1 AND a.state='Stopped' AND EXISTS(SELECT 1 FROM attempt_event e WHERE e.attempt_id=a.id AND e.to_state='Stopped' AND e.details->>'redrawRequestId'=$2) RETURNING a.id",[q.source_round_id,r.redraw_request_id])).rows;
 await caseEvent(db,user,r.case_id,'LAB_REDRAW_CANCELLED',{cancelledRound:r.round_number,reason:d.reason,resumeDecisions:stopped.length});
 await audit(db,user,'LAB_REDRAW_CANCELLED','redraw_request',r.redraw_request_id,{count:stopped.length});
 return {restoredRoundId:q.source_round_id,resumeDecisionRequired:stopped.length};
}

export async function setUrgent(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);const d=z.strictObject({attemptId:uuid,urgent:z.boolean(),reason:reasonText.optional()}).parse(input);   // owner 2026-11-03: Urgent is its own reason; the event still needs 8+ characters, so a standing text is used when none is typed
 const a=await lockedAttempt(db,user,d.attemptId);need(user,'batch.assign','write');
 if(a.urgent===d.urgent)return {urgent:a.urgent};
 await attemptEvent(db,user,{attemptId:a.attempt_id,caseId:a.case_id,type:d.urgent?'URGENT_SET':'URGENT_CLEARED',reason:d.reason??(d.urgent?'ระบุเป็นงานด่วน':'ยกเลิกงานด่วน')});
 await audit(db,user,d.urgent?'LAB_URGENT_SET':'LAB_URGENT_CLEARED','analytical_attempt',a.attempt_id);
 return {urgent:d.urgent};
}
export async function setHold(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);const d=z.strictObject({attemptId:uuid,hold:z.boolean(),reason:reasonText}).parse(input);
 const a=await lockedAttempt(db,user,d.attemptId);need(user,'specimen.hold','write');
 if(a.hold===d.hold)return {hold:a.hold};
 await attemptEvent(db,user,{attemptId:a.attempt_id,caseId:a.case_id,type:d.hold?'HOLD_SET':'HOLD_RELEASED',reason:d.reason,stage:d.hold?null:a.hold_stage});
 await audit(db,user,d.hold?'LAB_HOLD_SET':'LAB_HOLD_RELEASED','analytical_attempt',a.attempt_id);
 return {hold:d.hold};
}
async function bumpSheet(db:Queryable,batchId:string,slot:number){
 const sheet=slot<=16?1:slot<=32?2:3;
 await db.query("UPDATE lab_task_sheet SET placement_version=placement_version+1,state=CASE WHEN state='PlanChecked' THEN 'Draft' ELSE state END,plan_checked_by=NULL,plan_checked_at=NULL,plan_checked_version=NULL WHERE batch_id=$1 AND sheet_number=$2",[batchId,sheet]);
 await db.query('UPDATE lab_batch SET version=version+1 WHERE id=$1',[batchId]);
}

// OWNER-LAB-025: a reprint reason is optional free text (no minimum length); first print vs reprint is decided by the server.
const labelInput=z.strictObject({roundIds:z.array(uuid).min(1).max(48).refine(v=>new Set(v).size===v.length,'DUPLICATE_ROUND'),includeName:z.boolean(),reason:z.string().trim().min(1).max(500).refine(v=>!/\d{13}/.test(v)&&!/[\u0000-\u001f]/.test(v),'REASON_TEXT_INVALID').optional()});
/** Owner Lock §5: labels come only from an already-issued LN Halos; printing/reprinting never issues or changes a number. */
async function labelSamples(db:Queryable,user:Staff,d:z.infer<typeof labelInput>){
 const rows=(await db.query<{round_id:string;case_id:string;ln:string;ln_halos:string;resampling:boolean;round_state:string;unit_id:string|null;registration_origin:string;prints:number;name:string|null}>(`SELECT n.round_id,n.case_id,l.ln,n.ln_halos,(n.original_round_id IS NOT NULL) resampling,r.state round_state,
   (SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=n.case_id ORDER BY s.unit_id LIMIT 1) unit_id,c.registration_origin,(SELECT count(*) FROM label_print_item i WHERE i.round_id=n.round_id)::int prints,
   (SELECT w.draft->'patient'->>'syntheticName' FROM p2_workspace w JOIN specimen_round wr ON wr.id=w.round_id WHERE w.case_id=n.case_id ORDER BY wr.round_number DESC LIMIT 1) name
  FROM specimen_lab_number n JOIN specimen_round r ON r.id=n.round_id JOIN nipt_case c ON c.id=n.case_id JOIN case_ln l ON l.id=r.case_ln_id WHERE n.round_id=ANY($1::uuid[])`,[d.roundIds])).rows;
 const byRound=new Map(rows.map(r=>[r.round_id,r]));
 const ordered=d.roundIds.map(id=>{const r=byRound.get(id);if(!r||!caseVisible(user,r))throw new LabError('LN_HALOS_NOT_ISSUED_OR_NOT_VISIBLE',404,{roundId:id});if(['Cancelled'].includes(r.round_state))throw new LabError('ROUND_CANCELLED',409,{roundId:id});return r;});
 const facts=await attemptFacts(db,'a.round_id=ANY($1::uuid[]) AND a.attempt_number=1',[d.roundIds]);
 const pregnancy=new Map(facts.map(f=>[f.round_id,f.pregnancy]));
 const originalIdentifiers=await migrationOriginalIdentifiers(db,d.roundIds);
 const unconfirmed=ordered.filter(r=>!originalIdentifiers.has(r.round_id)&&!pregnancy.get(r.round_id)).map(r=>r.round_id);
 if(unconfirmed.length)throw new LabError('PREGNANCY_TYPE_UNCONFIRMED',422,{roundIds:unconfirmed});
 // Name only on explicit request, only a synthetic name the user may already read for that case (Owner Lock §3 line 3).
 // Tube labels print the display code (OD-R1a): a redraw S2 shows BASE[D]R, never the S1 text.
 const samples=ordered.map(r=>({ln:r.ln,lnHalos:originalIdentifiers.get(r.round_id)??specimenDisplayCode(r.ln_halos,pregnancy.get(r.round_id)!,r.resampling),patientName:d.includeName&&r.name&&/^(SYNTHETIC|จำลอง|ผู้รับบริการจำลอง)/.test(r.name)?r.name:null}));
 return {ordered,samples,html:buildTubeLabelsHtml(samples),reprint:ordered.some(r=>r.prints>0)};
}
export async function previewLabels(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'label.print','write');const d=labelInput.parse(input);
 const {samples,html,reprint}=await labelSamples(db,user,d);
 await audit(db,user,'LAB_LABEL_PREVIEWED','label_print_job',undefined,{count:samples.length});
 return {html,reprint,stickers:samples.length*4,halves:samples.length*8,codes:samples.map(s=>s.lnHalos)};
}
export async function printLabels(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'label.print','write');const d=labelInput.parse(input);
 const {ordered,samples,html,reprint}=await labelSamples(db,user,d);
 const job=(await db.query<{id:string}>('INSERT INTO label_print_job(actor_id,kind,reason,sample_count,include_name,html_sha256) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[user.id,reprint?'REPRINT':'PRINT',d.reason??null,samples.length,d.includeName,createHash('sha256').update(html).digest('hex')])).rows[0].id;
 for(const [i,r] of ordered.entries())await db.query('INSERT INTO label_print_item(job_id,position,round_id,printed_code) VALUES($1,$2,$3,$4)',[job,i+1,r.round_id,samples[i].lnHalos]);
 for(const r of ordered)await caseEvent(db,user,r.case_id,reprint?'LAB_LABEL_REPRINTED':'LAB_LABEL_PRINTED',{jobId:job});
 await audit(db,user,reprint?'LAB_LABEL_REPRINTED':'LAB_LABEL_PRINTED','label_print_job',job,{count:samples.length,outcome:d.includeName?'WITH_NAME':'WITHOUT_NAME'});
 return {jobId:job,kind:reprint?'REPRINT':'PRINT',html};
}

const ACTION_REASON_TEXT:Record<string,string>={QC1_LOW:'QC1 ต่ำกว่าเกณฑ์',LIBRARY_FAILURE:'Library ล้มเหลว',BATCH_CANCELLED:'Batch ถูกยกเลิก',STOPPED_BY_LAB:'Lab หยุดงาน',ABNORMAL_RESULT:'ผลผิดปกติ — ตรวจยืนยัน',
 QC1_FAILED:'QC1 ไม่ผ่าน',QC_SAMPLE_FAILED:'QC ระดับตัวอย่างไม่ผ่าน',FETAL_FRACTION_LOW:'FF ต่ำ',SPECIMEN_PROBLEM:'ปัญหาสิ่งส่งตรวจ',OTHER:'อื่น ๆ'};
/** OWNER-LAB-012/028 Sample Action Center: one popup action replaces the separate inline "ยืนยันผลไม่สำเร็จ" step.
 *  An attempt still Assigned/InProgress first gets the existing failure confirmation for the chosen stage (same evidence
 *  rule), then the chosen action runs through the existing function and all of its guards, in the caller's transaction.
 *  Free text is mandatory only for an override that creates a 5th or later attempt; otherwise the selected reason is the note. */
export async function actionCenter(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 const d=z.strictObject({attemptId:uuid,kind:z.enum(['RE_LIBRARY','RE_EXTRACTION','RE_SAMPLING','NO_CALL','OUT_LAB']),stage:z.enum(FAILURE_STAGES).optional(),
  reasonCode:z.string().max(40).optional(),note:z.string().trim().max(500).optional()}).parse(input);
 const a=await lockedAttempt(db,user,d.attemptId);
 const reasonLabel=d.reasonCode?ACTION_REASON_TEXT[d.reasonCode]:undefined;
 if(d.reasonCode&&!reasonLabel)throw new LabError('REASON_CODE_INVALID',422);
 const override=['RE_LIBRARY','RE_EXTRACTION'].includes(d.kind)&&a.overall_ordinal>=4;
 // ส่ง OUT LAB (Owner 2026-12-25): same permission as the ส่ง OUT LAB button; a sample not yet on a Task List uses that button instead.
 if(d.kind==='OUT_LAB'){
  need(user,'batch.assign','write');
  if(a.attempt_state==='Ready')throw new LabError('OUT_LAB_ACTION_REQUIRES_LAB_WORK',409);
  if(!d.reasonCode||!(REPEAT_REASONS as readonly string[]).includes(d.reasonCode))throw new LabError('REASON_CODE_INVALID',422);
 }

 const note=d.note&&d.note.length>=8?d.note:`${reasonLabel??'เลือกจาก Action Center'} (เลือกจากรายการ)`;
 const live=['Assigned','InProgress'].includes(a.attempt_state);
 if(live&&d.kind!=='RE_SAMPLING'){
  if(!d.stage)throw new LabError('FAILURE_STAGE_REQUIRED',422);
  await confirmFailure(db,user,{attemptId:a.attempt_id,stage:d.stage,confirmed:true,note});
 }
 // Owner 2026-11-17: issuing a report already moves the attempt to FinalQcAccepted (QC5), so an abnormal result whose report was issued but
 // NOT sent is repeated from here too. Nothing sent may be repeated (Owner's choice). The unsent report stays and is listed under
 // "ต้องจัดการ" as ATTEMPT_REPEATED with the discard button (release-queue), so no step is left without a way on.
 let abnormalAnalysed=false;
 if(['AnalysisComplete','FinalQcAccepted'].includes(a.attempt_state)&&(d.kind==='RE_LIBRARY'||d.kind==='RE_EXTRACTION'||d.kind==='OUT_LAB')){
  if(d.stage!=='ABNORMAL_RESULT')throw new LabError('ABNORMAL_RESULT_STAGE_REQUIRED',422);
  need(user,'qc.record');
  if((await db.query("SELECT 1 FROM result_release r JOIN result_report_version v ON v.id=r.version_id WHERE v.attempt_id=$1 AND r.state='Active'",[a.attempt_id])).rows.length)throw new LabError('ABNORMAL_RESULT_ALREADY_SENT',409);
  await attemptEvent(db,user,{attemptId:a.attempt_id,caseId:a.case_id,type:'FAILURE_CONFIRMED',stage:'ABNORMAL_RESULT',reason:note,details:{batchId:a.slot_batch_id,slot:a.slot_number,roundId:a.round_id,analysed:true}});
  await audit(db,user,'LAB_FAILURE_CONFIRMED','analytical_attempt',a.attempt_id,{outcome:'ABNORMAL_RESULT'});
  // AnalysisComplete may still fail (transition guard); FinalQcAccepted is superseded directly by the repeat below.
  if(a.attempt_state==='AnalysisComplete')await setAttemptState(db,user,{id:a.attempt_id,case_id:a.case_id,state:'AnalysisComplete'},'QcFailed',{stage:'ABNORMAL_RESULT',reason:note},{qcFailedStage:'ABNORMAL_RESULT'});
  else abnormalAnalysed=true;
 }
 if(d.kind==='NO_CALL')return {kind:d.kind,...await noCall(db,user,{attemptId:a.attempt_id,note})};
 if(d.kind==='OUT_LAB')return {kind:d.kind,...await orderOutLabAttempt(db,user,{attemptId:a.attempt_id,reasonCode:d.reasonCode!,note},abnormalAnalysed)};
 if(d.kind==='RE_SAMPLING'){
  if(!d.reasonCode||!(REDRAW_REASONS as readonly string[]).includes(d.reasonCode))throw new LabError('REASON_CODE_INVALID',422);
  return {kind:d.kind,...await orderRedraw(db,user,{caseId:a.case_id,reasonCode:d.reasonCode,note})};
 }
 if(!d.reasonCode||!(REPEAT_REASONS as readonly string[]).includes(d.reasonCode))throw new LabError('REASON_CODE_INVALID',422);
 return {kind:d.kind,override,...await orderRepeat(db,user,{attemptId:a.attempt_id,level:d.kind==='RE_LIBRARY'?'RE_LIBRARY':'RE_EXTRACTION',reasonCode:d.reasonCode,note},abnormalAnalysed?{abnormalAnalysed:true}:{})};
}
