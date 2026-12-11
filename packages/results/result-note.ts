import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {authorize,type Role} from '../security/policy';
import {LabError,assertSession,audit,uuid,caseVisible,type Staff} from '../lab/core';

/** หมายเหตุผลตรวจ (Owner 2026-12-11): one note per round that holds an issued result; the Lab writes, edits or removes it.
 *  Every save is a new row of result_note (migration 244); the newest row is the note. */
export type ResultNote={body:string;at:string;by:string};
const ANC_ROLES:readonly Role[]=['ANC_NURSE','ANC_SUPERVISOR'];
/** Owner 2026-12-11: the popup before the result is for ANC (doctors and nurses) only; the Lab sees the note under the result. */
export const seesNotePopup=(user:Staff)=>user.roles.some(r=>ANC_ROLES.includes(r));

/** Current notes of the given rounds (removed notes are absent). */
export async function currentResultNotes(db:Queryable,roundIds:string[]):Promise<Map<string,ResultNote>>{
 if(!roundIds.length)return new Map();
 const rows=(await db.query<{round_id:string;body:string|null;created_at:Date;by:string}>(
  `SELECT DISTINCT ON(n.round_id) n.round_id,n.body,n.created_at,COALESCE(NULLIF(u.display_name,''),u.username) "by"
    FROM result_note n JOIN app_user u ON u.id=n.actor_id WHERE n.round_id=ANY($1::uuid[]) ORDER BY n.round_id,n.sequence DESC`,[roundIds])).rows;
 return new Map(rows.filter(r=>r.body!==null).map(r=>[r.round_id,{body:r.body!,at:new Date(r.created_at).toISOString(),by:r.by}]));
}

const input=z.strictObject({caseId:uuid,roundId:uuid,body:z.string().max(1000)});
/** Save (or, with empty text, remove) the note of a round. Only after the round's result was issued: an Active RESULT release or a
 *  result already issued by the previous system (historical). Saving the same text again changes nothing. */
export async function saveResultNote(db:Queryable,user:Staff,raw:unknown){
 await assertSession(db,user);
 const d=input.parse(raw),body=d.body.trim()||null;
 const c=(await db.query<{registration_origin:string;unit_id:string|null}>(
  `SELECT c.registration_origin,(SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=c.id ORDER BY s.unit_id LIMIT 1) unit_id
    FROM nipt_case c JOIN specimen_round r ON r.case_id=c.id AND r.id=$2 WHERE c.id=$1`,[d.caseId,d.roundId])).rows[0];
 if(!c||!caseVisible(user,c))throw new LabError('NOT_FOUND',404);
 if(!authorize(user,'result.note.write',{unitId:c.unit_id??undefined,origin:c.registration_origin as 'ANC'}))throw new LabError('FORBIDDEN',403);
 const issued=(await db.query(`SELECT 1 FROM result_release WHERE round_id=$1 AND kind='RESULT' AND state='Active'
  UNION ALL SELECT 1 FROM historical_reported_result WHERE round_id=$1 LIMIT 1`,[d.roundId])).rows[0];
 if(!issued)throw new LabError('RESULT_NOTE_REQUIRES_ISSUED_RESULT',409);
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['result_note:'+d.roundId]);
 const prev=(await db.query<{body:string|null}>('SELECT body FROM result_note WHERE round_id=$1 ORDER BY sequence DESC LIMIT 1',[d.roundId])).rows[0];
 if((prev?.body??null)===body)return {changed:false,note:(await currentResultNotes(db,[d.roundId])).get(d.roundId)??null};
 const id=(await db.query<{id:string}>('INSERT INTO result_note(case_id,round_id,body,actor_id) VALUES($1,$2,$3,$4) RETURNING id',[d.caseId,d.roundId,body,user.id])).rows[0].id;
 await audit(db,user,'RESULT_NOTE_SAVED','RESULT_NOTE',id,{outcome:body?(prev?.body?'EDITED':'ADDED'):'REMOVED'});
 return {changed:true,note:(await currentResultNotes(db,[d.roundId])).get(d.roundId)??null};
}
