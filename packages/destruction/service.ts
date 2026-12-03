import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {assertSession,need,uuid,audit,LabError,type Staff} from '../lab/core';
import {isoDate,bangkokIsoDay} from '../domain/thai-date';

// บันทึกการทำลาย (Owner 2026-12-03): the register of destroyed primary tubes, separate from sample storage. Numbers are LN Halos, entered as
// in the Run photos: rows of "ตั้งแต่" with an optional "ถึง" (empty = one tube); only the 12-character base counts (D, R, -1 … are dropped).
const BASE=/^[0-9]{2}B[0-9]{9}$/;
const lnHalos=z.string().trim().transform(v=>v.toUpperCase().slice(0,12)).refine(v=>BASE.test(v),'LN_HALOS_RANGE_INVALID');
const createInput=z.strictObject({destroyedOn:isoDate,note:z.string().trim().max(500).default(''),
 ranges:z.array(z.strictObject({from:lnHalos,to:lnHalos.nullable().default(null)}).transform(r=>({from:r.from,to:r.to??r.from})).refine(r=>r.from<=r.to,'LN_HALOS_RANGE_ORDER')).min(1).max(100)});
const cancelInput=z.strictObject({id:uuid,reason:z.string().trim().min(1,'DESTRUCTION_REASON_REQUIRED').max(500)});
const searchText=z.string().trim().max(40).default('').transform(v=>v.toUpperCase().slice(0,12));
export type Span={from:string;to:string};
export type DestructionRecord={id:string;destroyedOn:string;ranges:Span[];tubeCount:number;note:string|null;createdBy:string;createdAt:string;cancelledBy:string|null;cancelledAt:string|null;cancelReason:string|null};
export type DestructionOverlap={from:string;to:string;destroyedOn:string;createdBy:string};
const spans=(stored:string[]):Span[]=>stored.map(r=>{const [from,to]=r.split('-');return {from,to};});
/** SQL: the LN Halos `value` lies in one of the ranges of record `d`. */
const covers=(value:string,d:string)=>`EXISTS(SELECT 1 FROM unnest(${d}.ln_halos_ranges) rr(r) WHERE ${value} BETWEEN split_part(rr.r,'-',1) AND split_part(rr.r,'-',2))`;

async function enter(db:Queryable,user:Staff,write:boolean){await assertSession(db,user);need(user,write?'destruction.write':'destruction.read',write?'write':'read');}

export async function createDestruction(db:Queryable,user:Staff,input:unknown){
 await enter(db,user,true);const d=createInput.parse(input);
 if(d.destroyedOn>bangkokIsoDay())throw new LabError('DESTRUCTION_DATE_FUTURE',422);
 const ranges=[...new Map(d.ranges.map(r=>[r.from+'-'+r.to,r])).values()].sort((a,b)=>(a.from+a.to).localeCompare(b.from+b.to));
 // One writer at a time, so two people cannot record the same tube between the check and the insert.
 await db.query("SELECT pg_advisory_xact_lock(hashtext('sample_destruction'))");
 const overlaps=(await db.query<{from:string;to:string;destroyed_on:string;display_name:string}>(`SELECT greatest(split_part(old.r,'-',1),new.f) "from",least(split_part(old.r,'-',2),new.t) "to",x.destroyed_on::text destroyed_on,u.display_name
  FROM unnest($1::text[],$2::text[]) new(f,t) JOIN sample_destruction x ON x.cancelled_at IS NULL CROSS JOIN LATERAL unnest(x.ln_halos_ranges) old(r) JOIN app_user u ON u.id=x.created_by
  WHERE split_part(old.r,'-',1)<=new.t AND split_part(old.r,'-',2)>=new.f ORDER BY 1,2 LIMIT 20`,[ranges.map(r=>r.from),ranges.map(r=>r.to)])).rows;
 if(overlaps.length)throw new LabError('DESTRUCTION_ALREADY_RECORDED',409,overlaps.map(o=>({from:o.from,to:o.to,destroyedOn:o.destroyed_on,createdBy:o.display_name} satisfies DestructionOverlap)));
 const id=(await db.query<{id:string}>('INSERT INTO sample_destruction(destroyed_on,ln_halos_ranges,note,created_by) VALUES($1,$2,$3,$4) RETURNING id',[d.destroyedOn,ranges.map(r=>r.from+'-'+r.to),d.note||null,user.id])).rows[0].id;
 await audit(db,user,'SAMPLE_DESTRUCTION_RECORDED','sample_destruction',id,{count:ranges.length});
 return {id};
}

export async function cancelDestruction(db:Queryable,user:Staff,input:unknown){
 await enter(db,user,true);const d=cancelInput.parse(input);
 const row=(await db.query<{cancelled_at:Date|null}>('SELECT cancelled_at FROM sample_destruction WHERE id=$1 FOR UPDATE',[d.id])).rows[0];
 if(!row)throw new LabError('NOT_FOUND',404);
 if(row.cancelled_at)throw new LabError('DESTRUCTION_ALREADY_CANCELLED',409);
 await db.query('UPDATE sample_destruction SET cancelled_by=$2,cancelled_at=clock_timestamp(),cancel_reason=$3 WHERE id=$1',[d.id,user.id,d.reason]);
 await audit(db,user,'SAMPLE_DESTRUCTION_CANCELLED','sample_destruction',d.id);
 return {id:d.id};
}

const PAGE_SIZE=50;
/** The register, newest destruction first. The search always finds destroyed numbers (and cancelled records): it is how the past is checked. */
export async function destructionList(db:Queryable,user:Staff,input:unknown){
 await enter(db,user,false);const d=z.strictObject({q:searchText,page:z.coerce.number().int().min(1).max(10000).default(1)}).parse(input);
 const where=`($1='' OR EXISTS(SELECT 1 FROM unnest(d.ln_halos_ranges) e(r) WHERE strpos(split_part(e.r,'-',1),$1)>0 OR strpos(split_part(e.r,'-',2),$1)>0)
  OR (length($1)=12 AND ${covers('$1','d')})
  OR EXISTS(SELECT 1 FROM specimen_lab_number n WHERE strpos(n.ln_halos,$1)>0 AND ${covers('n.ln_halos','d')}))`;
 const total=(await db.query<{n:number}>(`SELECT count(*)::int n FROM sample_destruction d WHERE ${where}`,[d.q])).rows[0].n;
 const rows=(await db.query<{id:string;destroyed_on:string;ln_halos_ranges:string[];tube_count:number;note:string|null;created_name:string;created_at:Date;cancelled_name:string|null;cancelled_at:Date|null;cancel_reason:string|null}>(
  `SELECT d.id,d.destroyed_on::text destroyed_on,d.ln_halos_ranges,d.note,d.created_at,d.cancelled_at,d.cancel_reason,c.display_name created_name,x.display_name cancelled_name,
    (SELECT count(DISTINCT n.ln_halos)::int FROM specimen_lab_number n WHERE ${covers('n.ln_halos','d')}) tube_count
   FROM sample_destruction d JOIN app_user c ON c.id=d.created_by LEFT JOIN app_user x ON x.id=d.cancelled_by
   WHERE ${where} ORDER BY d.destroyed_on DESC,d.created_at DESC LIMIT ${PAGE_SIZE} OFFSET $2`,[d.q,(d.page-1)*PAGE_SIZE])).rows;
 const records:DestructionRecord[]=rows.map(r=>({id:r.id,destroyedOn:r.destroyed_on,ranges:spans(r.ln_halos_ranges),tubeCount:r.tube_count,note:r.note,createdBy:r.created_name,createdAt:r.created_at.toISOString(),
  cancelledBy:r.cancelled_name,cancelledAt:r.cancelled_at?.toISOString()??null,cancelReason:r.cancel_reason}));
 return {records,total,page:d.page,totalPages:Math.max(1,Math.ceil(total/PAGE_SIZE))};
}

/** Choices of the number combo: LN Halos in the system that are not in a live destruction record, newest first. */
export async function destructionNumbers(db:Queryable,user:Staff,input:unknown){
 await enter(db,user,true);const d=z.strictObject({q:searchText}).parse(input);
 const rows=(await db.query<{ln_halos:string}>(`SELECT DISTINCT n.ln_halos FROM specimen_lab_number n
  WHERE ($1='' OR strpos(n.ln_halos,$1)>0)
   AND NOT EXISTS(SELECT 1 FROM p2_registration_void v WHERE v.case_id=n.case_id)
   AND NOT EXISTS(SELECT 1 FROM sample_destruction d WHERE d.cancelled_at IS NULL AND ${covers('n.ln_halos','d')})
  ORDER BY n.ln_halos DESC LIMIT 50`,[d.q])).rows;
 return {numbers:rows.map(r=>r.ln_halos)};
}
