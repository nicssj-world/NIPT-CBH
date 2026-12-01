import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {LabError,assertSession,audit,need,uuid,type Staff} from '../lab/core';
import {isoDate} from '../domain/thai-date';
import {VENDOR_EVALUATION_CRITERIA} from './vendor-vocab';
import {receiptsWhere,type Receipt} from './receiving';

// ประเมินผู้ขาย (Owner 2026-12-01: "เหมือน BM ทุกอย่าง"): port of Stock-BM lib/server/vendor-evaluation.ts and the vendor parts of
// lib/server/vendors.ts. Scoring, freezing and numbering run in the stock_* functions of migration 239.

type Row=Record<string,unknown>;
const s=(v:unknown)=>typeof v==='string'?v:v instanceof Date?v.toISOString():v==null?'':String(v);
const ns=(v:unknown)=>v==null?null:s(v);
const nn=(v:unknown)=>v==null?null:Number(v);
async function writer(db:Queryable,user:Staff){await assertSession(db,user);need(user,'stock.write');}
async function reader(db:Queryable,user:Staff){await assertSession(db,user);need(user,'stock.read','read');}
const text=(max:number)=>z.string().max(max).transform(v=>v.trim()).refine(v=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v),'TEXT_INVALID');
const fiscalYear=z.number().int().min(2500).max(3000);

// ── Policy ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export type PolicyCriterion={criterionCode:string;displayOrder:number;label:string;weight:number|null;evidenceDefinition:string;calculationDefinition:string;naDefinition:string};
export type EvaluationPolicy={id:string;version:string;status:'proposed'|'approved'|'retired';effectiveFromFiscalYear:number;effectiveToFiscalYear:number|null;passThreshold:number|null;
 minimumCoveragePercent:number|null;coverageStartDate:string;note:string|null;approvedAt:string|null;approvedByName:string|null;criteria:PolicyCriterion[]};
export async function listPolicies(db:Queryable,user:Staff):Promise<EvaluationPolicy[]>{
 await reader(db,user);
 const rows=(await db.query<Row>('SELECT *,coverage_start_date::text coverage_start_date FROM stock_vendor_evaluation_policy ORDER BY effective_from_fiscal_year DESC,created_at DESC')).rows;
 const crit=(await db.query<Row>('SELECT * FROM stock_vendor_evaluation_policy_criterion ORDER BY display_order')).rows;
 return rows.map(r=>({id:s(r.id),version:s(r.version),status:s(r.status) as EvaluationPolicy['status'],effectiveFromFiscalYear:Number(r.effective_from_fiscal_year),effectiveToFiscalYear:nn(r.effective_to_fiscal_year),
  passThreshold:nn(r.pass_threshold),minimumCoveragePercent:nn(r.minimum_coverage_percent),coverageStartDate:s(r.coverage_start_date).slice(0,10),note:ns(r.note),approvedAt:ns(r.approved_at),approvedByName:ns(r.approved_by_name_snapshot),
  criteria:crit.filter(c=>c.policy_id===r.id).map(c=>({criterionCode:s(c.criterion_code),displayOrder:Number(c.display_order),label:s(c.label),weight:nn(c.weight),evidenceDefinition:s(c.evidence_definition),
   calculationDefinition:s(c.calculation_definition),naDefinition:s(c.na_definition)}))}));
}
export const policyInput=z.strictObject({policyId:uuid.nullable(),version:text(60).pipe(z.string().min(1)),effectiveFromFiscalYear:fiscalYear,effectiveToFiscalYear:fiscalYear.nullable(),
 passThreshold:z.number().min(0).max(100),minimumCoveragePercent:z.number().min(0).max(100),coverageStartDate:isoDate,note:text(2000),
 criteria:z.array(z.strictObject({criterionCode:z.enum(VENDOR_EVALUATION_CRITERIA),weight:z.number().gt(0).max(100)})).length(8)});
export async function savePolicyProposal(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=policyInput.parse(input);
 const policy={version:v.version,effectiveFromFiscalYear:v.effectiveFromFiscalYear,effectiveToFiscalYear:v.effectiveToFiscalYear,passThreshold:v.passThreshold,minimumCoveragePercent:v.minimumCoveragePercent,coverageStartDate:v.coverageStartDate,note:v.note};
 await db.query('SAVEPOINT stock_policy');
 try{const id=(await db.query<{id:string}>('SELECT stock_save_policy_proposal($1,$2,$3,$4) id',[user.id,v.policyId,JSON.stringify(policy),JSON.stringify(v.criteria)])).rows[0].id;
  await db.query('RELEASE SAVEPOINT stock_policy');await audit(db,user,'STOCK_POLICY_SAVE','stock_vendor_evaluation_policy',id);return {policyId:id};}
 catch(e){await db.query('ROLLBACK TO SAVEPOINT stock_policy');if((e as {code?:string}).code==='23505')throw new LabError('STOCK_POLICY_VERSION_TAKEN',409);throw e;}
}
export async function approvePolicy(db:Queryable,user:Staff,policyId:string){
 await writer(db,user);await db.query('SELECT stock_approve_policy($1,$2)',[user.id,uuid.parse(policyId)]);
 await audit(db,user,'STOCK_POLICY_APPROVE','stock_vendor_evaluation_policy',policyId);return {policyId};
}

// ── Signers ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Signer={id:string;name:string;username:string;position:string|null;hasSignature:boolean};
export async function listSigners(db:Queryable,user:Staff):Promise<Signer[]>{
 await writer(db,user);return (await db.query<{j:Signer[]}>('SELECT stock_list_signers($1) j',[user.id])).rows[0].j;
}
export async function mySigner(db:Queryable,user:Staff){
 await writer(db,user);return (await db.query<{j:{position:string|null;hasSignature:boolean;signaturePng:string|null}}>('SELECT stock_my_signer($1) j',[user.id])).rows[0].j;
}
export async function setPosition(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=z.strictObject({userId:uuid,position:text(200)}).parse(input);
 await db.query('SELECT stock_set_user_position($1,$2,$3)',[user.id,v.userId,v.position]);await audit(db,user,'STOCK_SIGNER_POSITION','app_user',v.userId);return {userId:v.userId};
}
export async function saveSignature(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=z.strictObject({png:z.string().max(400000)}).parse(input);
 await db.query('SELECT stock_save_user_signature($1,$2)',[user.id,v.png]);await audit(db,user,'STOCK_SIGNATURE_SAVE','app_user',user.id);return {ok:true};
}
export async function clearSignature(db:Queryable,user:Staff){
 await writer(db,user);await db.query('SELECT stock_clear_user_signature($1)',[user.id]);await audit(db,user,'STOCK_SIGNATURE_CLEAR','app_user',user.id);return {ok:true};
}

// ── Vendor page: performance, receipts, invoices, annual reports, follow-ups ───────────────────────────────────────
export type Snapshot={vendor:{id:string;vendorCode:string;name:string;legalName:string|null;taxId:string|null;taxBranchCode:string;address:string|null};fiscalYear:number;
 coverage:{startDate:string;endDate:string;assessmentRequiredFrom:string;completed:number;pending:number;percentage:number|null};
 activity:{invoices:number;receipts:number;completedAssessments:number;pendingAssessments:number;openIssues:number;resolvedIssues:number};
 criteria:{criterionCode:string;displayOrder:number;numerator:number;denominator:number;applicable:boolean;percentage:number|null;supplementaryCount?:number}[];
 issues?:unknown[];receipts?:{eventNumber:string|null;receivedDate:string;invoiceNumber:string|null;assessmentState:string}[];assessments?:unknown[];capturedAt:string};
export async function vendorPerformance(db:Queryable,user:Staff,vendorId:string,fy:number):Promise<Snapshot>{
 await reader(db,user);return (await db.query<{j:Snapshot}>('SELECT stock_vendor_performance($1,$2) j',[uuid.parse(vendorId),fiscalYear.parse(fy)])).rows[0].j;
}
export async function vendorReceipts(db:Queryable,user:Staff,vendorId:string):Promise<Receipt[]>{
 await reader(db,user);return receiptsWhere(db,"r.vendor_id=$1 AND r.status='confirmed'",[uuid.parse(vendorId)]);
}
export type AnnualRevision={id:string;evaluationId:string;vendorId:string;fiscalYear:number;revisionNumber:number;status:'draft'|'final';policyId:string;policyVersion:string;policyStatus:string;
 evidence:Snapshot;evidenceStale:boolean|null;frozen:Record<string,unknown>|null;reportNumber:string|null;summary:string|null;strengths:string|null;risksConcerns:string|null;recommendations:string|null;
 evaluatorId:string|null;evaluatorName:string|null;evaluatorPosition:string|null;reviewerId:string|null;reviewerName:string|null;reviewerPosition:string|null;approverId:string|null;approverName:string|null;approverPosition:string|null;
 finalizedAt:string|null;isCurrent:boolean;supersededBy:string|null;createdAt:string;updatedAt:string};
const REVISION_SELECT=`SELECT r.*,e.vendor_id,e.fiscal_year,e.current_final_revision_id,p.version policy_version,p.status policy_status,
 (SELECT n.report_number FROM stock_vendor_annual_revision n WHERE n.supersedes_revision_id=r.id AND n.status='final' LIMIT 1) superseded_by
 FROM stock_vendor_annual_revision r JOIN stock_vendor_annual_evaluation e ON e.id=r.evaluation_id JOIN stock_vendor_evaluation_policy p ON p.id=r.policy_id`;
function toRevision(r:Row):AnnualRevision{
 return {id:s(r.id),evaluationId:s(r.evaluation_id),vendorId:s(r.vendor_id),fiscalYear:Number(r.fiscal_year),revisionNumber:Number(r.revision_number),status:s(r.status) as AnnualRevision['status'],policyId:s(r.policy_id),
  policyVersion:s(r.policy_version),policyStatus:s(r.policy_status),evidence:r.evidence_snapshot as Snapshot,evidenceStale:null,frozen:(r.frozen_snapshot as Record<string,unknown>|null)??null,reportNumber:ns(r.report_number),
  summary:ns(r.judgment_summary),strengths:ns(r.strengths),risksConcerns:ns(r.risks_concerns),recommendations:ns(r.recommendations),
  evaluatorId:ns(r.evaluator_id),evaluatorName:ns(r.evaluator_name_snapshot),evaluatorPosition:ns(r.evaluator_position_snapshot),reviewerId:ns(r.reviewer_id),reviewerName:ns(r.reviewer_name_snapshot),reviewerPosition:ns(r.reviewer_position_snapshot),
  approverId:ns(r.approver_id),approverName:ns(r.approver_name_snapshot),approverPosition:ns(r.approver_position_snapshot),finalizedAt:ns(r.finalized_at),isCurrent:r.current_final_revision_id===r.id,
  supersededBy:ns(r.superseded_by),createdAt:s(r.created_at),updatedAt:s(r.updated_at)};
}
/** A draft whose evidence no longer matches the live figures must be refreshed before it can be finalized (BM_ANNUAL_EVIDENCE_STALE). */
async function draftStale(db:Queryable,rev:AnnualRevision){
 if(rev.status!=='draft')return null;
 const r=(await db.query<{stale:boolean}>(`SELECT stock_evidence_hash(stock_vendor_evaluation_live_snapshot($1,$2))<>r.evidence_hash stale FROM stock_vendor_annual_revision r WHERE r.id=$3`,[rev.vendorId,rev.fiscalYear,rev.id])).rows[0];
 return r?.stale??null;
}
export async function listAnnualRevisions(db:Queryable,user:Staff,vendorId:string):Promise<AnnualRevision[]>{
 await reader(db,user);
 const rows=(await db.query<Row>(`${REVISION_SELECT} WHERE e.vendor_id=$1 ORDER BY e.fiscal_year DESC,r.revision_number DESC`,[uuid.parse(vendorId)])).rows;
 const out:AnnualRevision[]=[];for(const r of rows){const rev=toRevision(r);rev.evidenceStale=await draftStale(db,rev);out.push(rev);}return out;
}
export async function getAnnualRevision(db:Queryable,user:Staff,revisionId:string):Promise<AnnualRevision&{signatures:{evaluator:string|null;reviewer:string|null;approver:string|null}}>{
 await reader(db,user);
 const r=(await db.query<Row>(`${REVISION_SELECT} WHERE r.id=$1`,[uuid.parse(revisionId)])).rows[0];
 if(!r)throw new LabError('NOT_FOUND',404);
 const rev=toRevision(r);rev.evidenceStale=await draftStale(db,rev);
 return {...rev,signatures:{evaluator:ns(r.evaluator_signature),reviewer:ns(r.reviewer_signature),approver:ns(r.approver_signature)}};
}
export async function createAnnualDraft(db:Queryable,user:Staff,vendorId:string,input:unknown){
 await writer(db,user);const v=z.strictObject({fiscalYear}).parse(input);
 const id=(await db.query<{id:string}>('SELECT stock_create_annual_draft($1,$2,$3) id',[user.id,uuid.parse(vendorId),v.fiscalYear])).rows[0].id;
 await audit(db,user,'STOCK_ANNUAL_DRAFT','stock_vendor_annual_revision',id);return {revisionId:id};
}
export const draftInput=z.strictObject({summary:text(4000),strengths:text(4000),risksConcerns:text(4000),recommendations:text(4000),
 evaluatorId:uuid.nullable(),reviewerId:uuid.nullable(),approverId:uuid.nullable()});
export async function saveAnnualDraft(db:Queryable,user:Staff,revisionId:string,input:unknown){
 await writer(db,user);const v=draftInput.parse(input);
 await db.query('SELECT stock_save_annual_draft($1,$2,$3)',[user.id,uuid.parse(revisionId),JSON.stringify(v)]);return {revisionId};
}
export async function refreshAnnualDraft(db:Queryable,user:Staff,revisionId:string){
 await writer(db,user);await db.query('SELECT stock_refresh_annual_draft($1,$2)',[user.id,uuid.parse(revisionId)]);return {revisionId};
}
/** BM finalizeAnnual: the current text and signers are saved first, then the report is frozen and numbered VE-{พ.ศ.}-{0001}. */
export async function finalizeAnnual(db:Queryable,user:Staff,revisionId:string,input:unknown){
 await writer(db,user);const v=draftInput.parse(input);const id=uuid.parse(revisionId);
 await db.query('SELECT stock_save_annual_draft($1,$2,$3)',[user.id,id,JSON.stringify(v)]);
 const number=(await db.query<{n:string}>('SELECT stock_finalize_annual($1,$2) n',[user.id,id])).rows[0].n;
 await audit(db,user,'STOCK_ANNUAL_FINALIZE','stock_vendor_annual_revision',id);
 return {revisionId:id,reportNumber:number};
}
export type Followup={id:string;revisionId:string;reportNumber:string|null;fiscalYear:number;status:'open'|'in_progress'|'closed';responsibleUserId:string|null;responsibleName:string|null;dueDate:string|null;
 actionPlan:string|null;resolutionNote:string|null;updatedAt:string;closedAt:string|null};
export async function listFollowups(db:Queryable,user:Staff,vendorId:string):Promise<Followup[]>{
 await reader(db,user);
 return (await db.query<Row>(`SELECT f.*,f.due_date::text due_date,r.report_number,u.display_name responsible_name FROM stock_vendor_annual_followup f JOIN stock_vendor_annual_revision r ON r.id=f.revision_id
  LEFT JOIN app_user u ON u.id=f.responsible_user_id WHERE f.vendor_id=$1 ORDER BY f.created_at DESC`,[uuid.parse(vendorId)])).rows.map(r=>({id:s(r.id),revisionId:s(r.revision_id),reportNumber:ns(r.report_number),
  fiscalYear:Number(r.fiscal_year),status:s(r.status) as Followup['status'],responsibleUserId:ns(r.responsible_user_id),responsibleName:ns(r.responsible_name),dueDate:r.due_date==null?null:s(r.due_date).slice(0,10),
  actionPlan:ns(r.action_plan),resolutionNote:ns(r.resolution_note),updatedAt:s(r.updated_at),closedAt:ns(r.closed_at)}));
}
export const followupInput=z.strictObject({status:z.enum(['open','in_progress','closed']),responsibleUserId:uuid.nullable(),dueDate:isoDate.nullable(),actionPlan:text(4000),resolutionNote:text(4000),expectedUpdatedAt:z.string().min(1)});
export async function updateFollowup(db:Queryable,user:Staff,vendorId:string,followupId:string,input:unknown){
 await writer(db,user);const v=followupInput.parse(input);
 await db.query('SELECT stock_update_annual_followup($1,$2,$3,$4,$5,$6,$7,$8,$9)',[user.id,uuid.parse(vendorId),uuid.parse(followupId),v.status,v.responsibleUserId,v.dueDate,v.actionPlan,v.resolutionNote,v.expectedUpdatedAt]);
 await audit(db,user,'STOCK_FOLLOWUP_UPDATE','stock_vendor_annual_followup',followupId);return {followupId};
}

/** BM vendors/[id] trend: the five fiscal years up to `fy` — receipts, issues (open + resolved) and the official score of the current final report. */
export type TrendPoint={fiscalYear:number;receipts:number;issues:number;officialScore:number|null;officialResult:'pass'|'fail'|null};
export async function vendorTrend(db:Queryable,user:Staff,vendorId:string,fy:number):Promise<TrendPoint[]>{
 await reader(db,user);const id=uuid.parse(vendorId),last=fiscalYear.parse(fy);
 const official=new Map((await db.query<{fiscal_year:number;f:{score:number;result:'pass'|'fail'}|null}>(`SELECT e.fiscal_year,r.frozen_snapshot f FROM stock_vendor_annual_evaluation e
  JOIN stock_vendor_annual_revision r ON r.id=e.current_final_revision_id WHERE e.vendor_id=$1`,[id])).rows.map(r=>[Number(r.fiscal_year),r.f]));
 const out:TrendPoint[]=[];
 for(let y=last-4;y<=last;y++){const s=(await db.query<{j:Snapshot}>('SELECT stock_vendor_performance($1,$2) j',[id,y])).rows[0].j,o=official.get(y)??null;
  out.push({fiscalYear:y,receipts:s.activity.receipts,issues:s.activity.openIssues+s.activity.resolvedIssues,officialScore:o?.score??null,officialResult:o?.result??null});}
 return out;
}
