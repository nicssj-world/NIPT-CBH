import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {LabError,assertSession,audit,need,uuid,type Staff} from '../lab/core';
import {sniffImage,safeOriginalName} from '../run-photos/image';
import {MAX_PHOTO_BYTES,rootById} from '../run-photos/service';

// หลักฐานประกอบปัญหาผู้ขาย (port of Stock-BM attachments for 'vendor-issue'): JPEG, PNG, WebP, HEIC or PDF; added only while the
// issue is open (BM assertVendorIssueAttachmentAllowed); removing keeps the record.
export type EvidenceMediaType='image/jpeg'|'image/png'|'image/webp'|'image/heic'|'image/heif'|'application/pdf';
export type IssueEvidence={id:string;issueId:string;mediaType:EvidenceMediaType;originalName:string;byteSize:number;uploadedAt:string;uploadedByName:string};
export const evidenceMeta=z.strictObject({issueId:uuid,idempotencyKey:z.string().regex(/^[A-Za-z0-9_-]{16,80}$/)});
const isPdf=(b:Uint8Array)=>b.length>4&&b[0]===0x25&&b[1]===0x50&&b[2]===0x44&&b[3]===0x46;

/** Validates one file before anything is written. */
export function prepareEvidence(raw:unknown,file:{name:string;bytes:Buffer}){
 const meta=evidenceMeta.parse(raw);
 if(!file.bytes.length)throw new LabError('EMPTY_FILE',422);
 if(file.bytes.length>MAX_PHOTO_BYTES())throw new LabError('FILE_TOO_LARGE',413);
 const image=sniffImage(file.bytes),mediaType:EvidenceMediaType|null=image??(isPdf(file.bytes)?'application/pdf':null);
 if(!mediaType)throw new LabError('STOCK_EVIDENCE_TYPE',415);
 const name=mediaType==='application/pdf'?(file.name.replace(/[^\p{L}\p{M}\p{N}._ -]+/gu,'_').slice(-120).replace(/\.pdf$/i,'')||'evidence')+'.pdf':safeOriginalName(file.name,image!);
 return {meta,bytes:file.bytes,mediaType,name};
}
async function openIssue(db:Queryable,issueId:string){
 const r=(await db.query<{resolution_status:string}>('SELECT resolution_status FROM stock_vendor_issue WHERE id=$1 FOR UPDATE',[issueId])).rows[0];
 if(!r)throw new LabError('STOCK_ISSUE_NOT_FOUND',404);
 if(r.resolution_status!=='open')throw new LabError('STOCK_EVIDENCE_ISSUE_CLOSED',409);
}
/** Records a file whose bytes are already stored (and verified) under `root`. */
export async function recordEvidence(db:Queryable,user:Staff,p:ReturnType<typeof prepareEvidence>,stored:{root:{root_id:string};sha256:string}){
 await assertSession(db,user);need(user,'stock.write');
 const replay=(await db.query<{id:string;sha256:string}>('SELECT id,sha256 FROM stock_vendor_issue_evidence WHERE idempotency_key=$1',[p.meta.idempotencyKey])).rows[0];
 if(replay){if(replay.sha256!==stored.sha256)throw new LabError('IDEMPOTENCY_KEY_REUSED',409);return {evidenceId:replay.id,replayed:true};}
 await openIssue(db,p.meta.issueId);
 const id=(await db.query<{id:string}>(`INSERT INTO stock_vendor_issue_evidence(issue_id,root_id,sha256,byte_size,media_type,original_name,idempotency_key,uploaded_by)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,[p.meta.issueId,stored.root.root_id,stored.sha256,p.bytes.length,p.mediaType,p.name,p.meta.idempotencyKey,user.id])).rows[0].id;
 await db.query("INSERT INTO stock_audit_log(actor_id,action,entity_type,entity_id,detail) VALUES($1,'attachment.upload','stock-issue-evidence',$2,$3)",
  [user.id,id,JSON.stringify({issueId:p.meta.issueId,fileName:p.name,mediaType:p.mediaType,sha256:stored.sha256})]);
 await audit(db,user,'STOCK_ISSUE_EVIDENCE_UPLOADED','stock_vendor_issue_evidence',id);
 return {evidenceId:id,replayed:false};
}
export async function listEvidence(db:Queryable,issueIds:string[]):Promise<IssueEvidence[]>{
 if(!issueIds.length)return [];
 return (await db.query<{id:string;issue_id:string;media_type:EvidenceMediaType;original_name:string;byte_size:string;uploaded_at:Date;display_name:string}>(
  `SELECT e.id,e.issue_id,e.media_type,e.original_name,e.byte_size::text,e.uploaded_at,u.display_name FROM stock_vendor_issue_evidence e JOIN app_user u ON u.id=e.uploaded_by
   WHERE e.issue_id=ANY($1::uuid[]) AND e.removed_at IS NULL ORDER BY e.uploaded_at,e.id`,[issueIds])).rows.map(r=>({id:r.id,issueId:r.issue_id,mediaType:r.media_type,originalName:r.original_name,
  byteSize:Number(r.byte_size),uploadedAt:new Date(r.uploaded_at).toISOString(),uploadedByName:r.display_name}));
}
/** BM deletes an attachment at any time; here the record stays and the file stops showing. */
export async function removeEvidence(db:Queryable,user:Staff,id:string){
 await assertSession(db,user);need(user,'stock.write');
 const e=(await db.query<{issue_id:string;removed_at:Date|null}>('SELECT issue_id,removed_at FROM stock_vendor_issue_evidence WHERE id=$1 FOR UPDATE',[uuid.parse(id)])).rows[0];
 if(!e||e.removed_at)throw new LabError('NOT_FOUND',404);
 await db.query('UPDATE stock_vendor_issue_evidence SET removed_at=now(),removed_by=$2 WHERE id=$1',[id,user.id]);
 await db.query("INSERT INTO stock_audit_log(actor_id,action,entity_type,entity_id,detail) VALUES($1,'attachment.remove','stock-issue-evidence',$2,$3)",[user.id,id,JSON.stringify({issueId:e.issue_id})]);
 await audit(db,user,'STOCK_ISSUE_EVIDENCE_REMOVED','stock_vendor_issue_evidence',id);
 return {evidenceId:id};
}
export async function evidenceForServing(db:Queryable,user:Staff,id:string){
 await assertSession(db,user);need(user,'stock.read','read');
 const e=(await db.query<{id:string;root_id:string;sha256:string;media_type:EvidenceMediaType;original_name:string;removed_at:Date|null}>('SELECT id,root_id,sha256,media_type,original_name,removed_at FROM stock_vendor_issue_evidence WHERE id=$1',[uuid.parse(id)])).rows[0];
 if(!e||e.removed_at)throw new LabError('NOT_FOUND',404);
 const root=await rootById(db,e.root_id);if(!root)throw new LabError('NOT_FOUND',404);
 return {rootPath:root.root_path,hash:e.sha256,mediaType:e.media_type,name:e.original_name,id:e.id};
}
