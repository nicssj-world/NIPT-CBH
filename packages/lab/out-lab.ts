import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {lockLn} from '../db/registration';
import {LabError,uuid,need,assertSession,audit,attemptEvent,setAttemptState,caseVisible,type Staff} from './core';

// ส่ง OUT LAB (Owner 2026-12-23): a received sample sent to an outside lab. Marking moves the attempt Ready -> SentOutLab, so it leaves
// every lab task list (they offer Ready attempts only) and batch assignment refuses it; its PDF later links by HN alone (results/service).
// "ยกเลิกส่ง OUT LAB" returns it to Ready while no result is linked to its round. Same permission as งานด่วน / batch assignment.

export type OutLabItem={attemptId:string;outcome:'MARKED'|'ALREADY_MARKED'|'REFUSED';code?:string};
type Row={attempt_id:string;case_id:string;round_id:string;ln:string;state:string;current:boolean;latest:boolean;eqa:boolean;registration_origin:string;unit_id:string|null};

async function locked(db:Queryable,user:Staff,attemptId:string):Promise<Row>{
 const q=`SELECT a.id attempt_id,a.case_id,a.round_id,l.ln,a.state,(c.current_round_id=a.round_id) current,
   a.attempt_number=(SELECT max(b.attempt_number) FROM analytical_attempt b WHERE b.round_id=a.round_id) latest,
   EXISTS(SELECT 1 FROM eqa_case e WHERE e.case_id=a.case_id) eqa,c.registration_origin,
   (SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=c.id ORDER BY s.unit_id LIMIT 1) unit_id
  FROM analytical_attempt a JOIN nipt_case c ON c.id=a.case_id JOIN specimen_round r ON r.id=a.round_id JOIN case_ln l ON l.id=r.case_ln_id WHERE a.id=$1`;
 const first=(await db.query<Row>(q,[attemptId])).rows[0];
 if(!first||!caseVisible(user,first))throw new LabError('NOT_FOUND',404);
 await lockLn(db,first.ln);await db.query('SELECT id FROM nipt_case WHERE id=$1 FOR UPDATE',[first.case_id]);await db.query('SELECT id FROM analytical_attempt WHERE id=$1 FOR UPDATE',[attemptId]);
 return (await db.query<Row>(q,[attemptId])).rows[0];
}
const refusal=(a:Row)=>a.eqa?'OUT_LAB_EQA':a.registration_origin==='HISTORICAL'?'OUT_LAB_HISTORICAL':!a.current||!a.latest?'OUT_LAB_NOT_CURRENT':a.state!=='Ready'?'OUT_LAB_NOT_READY':null;

/** "ส่ง OUT LAB" for one or many samples (lab task list ticks or the case page). Each row is decided on its own: refused rows write nothing. */
export async function markOutLab(db:Queryable,user:Staff,input:unknown):Promise<{items:OutLabItem[]}>{
 await assertSession(db,user);need(user,'batch.assign','write');
 const d=z.strictObject({attemptIds:z.array(uuid).min(1).max(200).refine(v=>new Set(v).size===v.length,'DUPLICATE_ATTEMPT')}).parse(input);
 const done=new Map<string,OutLabItem>();
 // Fixed lock order so two overlapping selections cannot deadlock; the answer keeps the request order.
 for(const attemptId of [...d.attemptIds].sort()){
  const a=await locked(db,user,attemptId);
  if(a.state==='SentOutLab'){done.set(attemptId,{attemptId,outcome:'ALREADY_MARKED'});continue;}
  const code=refusal(a);
  if(code){done.set(attemptId,{attemptId,outcome:'REFUSED',code});continue;}
  await setAttemptState(db,user,{id:a.attempt_id,case_id:a.case_id,state:a.state},'SentOutLab',{reason:'OUT_LAB'});
  await attemptEvent(db,user,{attemptId:a.attempt_id,caseId:a.case_id,type:'OUT_LAB_SET',reason:'ส่งตรวจที่แล็บภายนอก (ส่ง OUT LAB)'});
  await audit(db,user,'LAB_OUT_LAB_SET','analytical_attempt',a.attempt_id);
  done.set(attemptId,{attemptId,outcome:'MARKED'});
 }
 return {items:d.attemptIds.map(id=>done.get(id)!)};
}

/** "ยกเลิกส่ง OUT LAB": back to Ready and the task list, only while no result version is linked to the sample's round. */
export async function cancelOutLab(db:Queryable,user:Staff,input:unknown):Promise<{attemptId:string;state:'Ready'}>{
 await assertSession(db,user);need(user,'batch.assign','write');
 const d=z.strictObject({attemptId:uuid}).parse(input);
 const a=await locked(db,user,d.attemptId);
 if(a.state!=='SentOutLab')throw new LabError('OUT_LAB_NOT_MARKED',409);
 if((await db.query("SELECT 1 FROM result_report_version WHERE round_id=$1 AND kind='RESULT' AND state IN ('Linked','ValidationBlocked','PendingCertification','CertifiedReleased') LIMIT 1",[a.round_id])).rows.length)
  throw new LabError('OUT_LAB_RESULT_LINKED',409);
 await setAttemptState(db,user,{id:a.attempt_id,case_id:a.case_id,state:a.state},'Ready',{reason:'OUT_LAB_CANCELLED'});
 await attemptEvent(db,user,{attemptId:a.attempt_id,caseId:a.case_id,type:'OUT_LAB_CLEARED',reason:'ยกเลิกส่งตรวจที่แล็บภายนอก'});
 await audit(db,user,'LAB_OUT_LAB_CLEARED','analytical_attempt',a.attempt_id);
 return {attemptId:a.attempt_id,state:'Ready'};
}
