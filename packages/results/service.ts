import {matchMigrationPdf,type MigrationPdfTarget} from '../migration/bulk-pdf';
import {currentPatientNames} from '../migration/pdf-identity';
import {migrationResultEvidence,migrationPredicates} from '../migration/result-eligibility';
import {createHash,randomUUID} from 'node:crypto';
import {readHisDeliveryStatuses} from './his-status';
import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {lockLn} from '../db/registration';
import type {FileStore} from '../storage';
import {readActiveSettings} from '../settings/service';
import {SETTINGS} from '../settings/catalog';
import {authorize} from '../security/policy';
import {LabError,need,assertSession,audit,uuid,reasonText,attemptFacts,commonFacts,caseVisible,setAttemptState,REDRAW_REASONS,type Staff} from '../lab/core';
import {QuarantineError} from './extract';
import {registerIntake,parseIntake} from './intake';
import {isNoCallReport,missingRequired,type Parsed} from './parser';
import {resultPredicates,noticePredicates,decideGate,crossFailures,type Cmp,type CrossCheck,type Purpose,type GateDecision,type GatePredicate} from './gates';
import {attemptEvidence} from './evidence';
import {halosReportEvidence} from './halos-evidence';
import {benchAttemptEvidence} from '../lab/bench-evidence';
import {reviewBenchForResult} from '../lab/bench-review';
import {operationalWorkflow} from '../lab/operational';
import {digest} from '../pooling/calculation';
import {isoDate} from '../domain/thai-date';
import {reportDownloadName} from '../readygen/report-name';
import {currentResultNotes,seesNotePopup} from './result-note';

// P5 Result Management service (Plan §11, §5.7–§5.10). Restricted synthetic: every path ends before release. Certification is
// evaluated in the acting transaction and then answered with RELEASE_HOLD (AL-5/OD-05/OD-07); the database refuses any release.
export const P5_JOB_KINDS=['synthetic_result_test_path','synthetic_result_scan','synthetic_result_preview','synthetic_result_parse'] as const;
export type P5JobKind=typeof P5_JOB_KINDS[number];
export type ResultSettings=z.infer<typeof SETTINGS.result_management.schema>;
export async function resultSettings(db:Queryable):Promise<ResultSettings>{const s=await readActiveSettings(db);return SETTINGS.result_management.schema.parse(s.result_management??SETTINGS.result_management.default);}
export const limitsOf=(s:ResultSettings)=>({maxBytes:s.maxUploadMb*1024*1024,acceptZip:s.acceptZip});
const date=isoDate;
const rowVersion=z.number().int().min(0);
export const REDRAW_LABELS:Record<typeof REDRAW_REASONS[number],string>={QC1_FAILED:'คุณภาพตัวอย่าง (QC) ไม่ผ่าน',QC_SAMPLE_FAILED:'คุณภาพตัวอย่างไม่ผ่าน',FETAL_FRACTION_LOW:'ปริมาณ DNA ของทารกต่ำ',SPECIMEN_PROBLEM:'ปัญหาสิ่งส่งตรวจ',OTHER:'เหตุผลอื่น (ข้อความรอ OD-11)'};

// ---------- Jobs: Test Path / Scan / Preview run in the worker; the web only queues them ----------
const selectionSchema=z.strictObject({paths:z.array(z.strictObject({path:z.string().min(1).max(500).refine(p=>!/(^|\/)\.\.?(\/|$)|^\/|\\|:/.test(p),'UNSAFE_PATH'),sha256:z.string().regex(/^[a-f0-9]{64}$/)})).min(1).max(50)});
export async function queueResultJob(db:Queryable,user:Staff,kind:P5JobKind,input:unknown={}){
 await assertSession(db,user);need(user,'result.import');
 if(kind==='synthetic_result_parse')throw new LabError('INVALID_REQUEST');
 const payload={...(kind==='synthetic_result_preview'?selectionSchema.parse(input):{}),actorId:user.id};
 const id=(await db.query<{id:string}>('INSERT INTO job_outbox(kind,payload,idempotency_key) VALUES($1,$2,$3) RETURNING id',[kind,JSON.stringify(payload),'p5:'+randomUUID()])).rows[0].id;
 await audit(db,user,'RESULT_JOB_QUEUED','JOB',id,{reasonCode:kind});return id;
}
export async function resultJob(db:Queryable,user:Staff,id:string){
 need(user,'result.import');uuid.parse(id);
 const j=(await db.query<{id:string;kind:string;state:string;payload:{actorId?:string};created_at:Date;result:Record<string,unknown>|null;completed_at:Date|null}>('SELECT o.id,o.kind,o.state,o.payload,o.created_at,r.result,r.completed_at FROM job_outbox o LEFT JOIN integration_job_receipt r ON r.outbox_id=o.id WHERE o.id=$1',[id])).rows[0];
 if(!j||!(P5_JOB_KINDS as readonly string[]).includes(j.kind)||j.payload.actorId!==user.id)throw new LabError('NOT_FOUND',404);
 const intakes=['synthetic_result_preview','synthetic_result_parse'].includes(j.kind)&&j.result?await intakeRows(db,user,id):[];
 return {id:j.id,kind:j.kind,state:j.result?'Completed':j.state,result:j.result,createdAt:j.created_at,completedAt:j.completed_at,intakes};
}

/** Browser file picker (alternative channel, as in NIPTY): bytes are stored immutably and parsed by the worker like folder files. */
export async function registerUploads(db:Queryable,user:Staff,store:FileStore,files:{name:string;bytes:Buffer}[]){
 await assertSession(db,user);need(user,'result.import');
 if(files.length<1||files.length>20)throw new LabError('FILE_COUNT_INVALID');
 const s=await resultSettings(db),limits=limitsOf(s);
 const jobId=(await db.query<{id:string}>("INSERT INTO job_outbox(kind,payload,idempotency_key) VALUES('synthetic_result_parse',$1,$2) RETURNING id",[JSON.stringify({actorId:user.id}),'p5:'+randomUUID()])).rows[0].id;
 const rejected:{name:string;code:string}[]=[];let accepted=0;
 for(const f of files){
  try{if(!f.bytes.length)throw new QuarantineError('EMPTY_FILE');if(f.bytes.length>limits.maxBytes)throw new QuarantineError('FILE_TOO_LARGE');
   await registerIntake(db,store,{source:'UPLOAD',relativePath:null,originalName:f.name,actorId:user.id,jobId},f.bytes);accepted++;}
  catch(e){if(!(e instanceof QuarantineError))throw e;rejected.push({name:f.name.slice(0,120),code:e.message});}
 }
 await audit(db,user,'RESULT_UPLOAD_QUEUED','JOB',jobId,{count:accepted});
 return {jobId,accepted,rejected};
}

// ---------- Preview rows and candidates ----------
type IntakeRow={id:string;source:string;relative_path:string|null;original_name:string;member_name:string|null;parent_id:string|null;sha256:string;byte_size:string;container:string|null;state:string;reject_code:string|null;duplicate_of:string|null;template_kind:string|null;parsed:Parsed|null;created_at:Date};
/** A14 (Owner 2026-10-13): duplicates are SHA-256 only. A same-name file with different bytes is a *name conflict*: it is warned,
 *  acknowledged on import and classified (new report / revision) by the people who link it — never skipped, never auto-revised. */
export async function nameConflicts(db:Queryable,name:string,sha:string,jobId:string|null,intakeId:string){
 const versions=(await db.query<{id:string;state:string;imported_at:Date}>("SELECT v.id,v.state,v.imported_at FROM result_report_version v JOIN result_intake_file i ON i.id=v.intake_file_id WHERE lower(coalesce(i.member_name,i.original_name))=lower($1) AND v.sha256<>$2 ORDER BY v.imported_at",[name,sha])).rows;
 const batch=jobId?Number((await db.query<{n:number}>("SELECT count(*)::int n FROM result_intake_file WHERE job_id=$1 AND id<>$2 AND lower(coalesce(member_name,original_name))=lower($3) AND sha256<>$4 AND container IS DISTINCT FROM 'ZIP_BATCH'",[jobId,intakeId,name,sha])).rows[0].n):0;
 return {versions:versions.map(x=>({id:x.id,state:x.state,importedAt:x.imported_at})),sameBatch:batch};
}
const hasConflict=(c:{versions:unknown[];sameBatch:number})=>c.versions.length>0||c.sameBatch>0;
export async function intakeRows(db:Queryable,user:Staff,jobId:string){
 const rows=(await db.query<IntakeRow>('SELECT id,source,relative_path,original_name,member_name,parent_id,sha256,byte_size,container,state,reject_code,duplicate_of,template_kind,parsed,created_at FROM result_intake_file WHERE job_id=$1 AND actor_id=$2 ORDER BY created_at,original_name,member_name NULLS FIRST',[jobId,user.id])).rows;
 const s=await resultSettings(db);
 return Promise.all(rows.map(async r=>({id:r.id,source:r.source,file:r.relative_path??r.original_name,member:r.member_name,parentId:r.parent_id,sha256:r.sha256,size:Number(r.byte_size),container:r.container,state:r.state,rejectCode:r.reject_code,duplicateOf:r.duplicate_of,
  templateKind:r.template_kind,nameConflicts:r.container==='ZIP_BATCH'?{versions:[],sameBatch:0}:await nameConflicts(db,r.member_name??r.original_name,r.sha256,jobId,r.id),summary:r.parsed?summary(r.parsed):null,candidates:r.parsed&&r.parsed.templateKind!=='UNKNOWN'?(await linkCandidates(db,user,r.parsed,s)).length:0})));
}
export function summary(p:Parsed){
 const v=(f:{value:unknown}|undefined)=>f?.value??null;
 return {result:v(p.results.result),labNumber:v(p.identifiers.labNumber),hn:v(p.identifiers.hn),patientName:v(p.identifiers.patientName),collectionDate:v(p.identifiers.collectionDate),reportedDate:v(p.identifiers.reportedDate),
  t21:v(p.results.t21),t18:v(p.results.t18),t13:v(p.results.t13),sca:p.templateKind==='SINGLETON'?[p.results.xo,p.results.xxx,p.results.xxy,p.results.xyy].map(f=>f.value??'อ่านไม่ได้'):null,yChromosome:v(p.results.yChromosome),
  fetalFraction:v(p.results.fetalFraction),qc:v(p.results.qc),needsManualReview:p.needsManualReview,abnormal:p.abnormal,unreadable:missingRequired(p),noticeCategory:p.noticeCategory};
}

export type RoundRequest={dob:string|null;edd:string|null;pregnancy:'Singleton'|'Twins'|null;fetalSex:string|null;dates:string[]};
export async function roundRequest(db:Queryable,roundId:string):Promise<RoundRequest>{
 // EQA: the organizer's referral card is the request. The card gives GA by scan at collection, not an EDD; the engine's GA
 // cross-check needs an anchor, so one is derived (collection date + 280 - GA days). It is internal: the report prints GA only.
 const eqa=(await db.query<{dob:string;edd:string;pregnancy:'Singleton'|'Twins';d:string}>("SELECT e.dob::text dob,(e.collection_date+(280-(e.ga_weeks*7+e.ga_days)))::text edd,e.pregnancy,e.collection_date::text d FROM eqa_case e WHERE e.round_id=$1",[roundId])).rows[0];
 if(eqa)return {dob:eqa.dob,edd:eqa.edd,pregnancy:eqa.pregnancy,fetalSex:null,dates:[eqa.d]};
 const r=(await db.query<{request_mode:string|null;draft:{patient?:{dob?:string|null};pregnancy?:{edd?:string|null;type?:string|null;fetalSex?:string|null}}|null;panel:{dob?:string|null;edd?:string|null;pregnancyType?:string;fetalSex?:string}|null;round_date:string|null;dates:string[]}>(
  `SELECT (SELECT request_mode FROM p2_workspace WHERE round_id=$1) request_mode,(SELECT d.payload->'draft' FROM p2_document_revision d WHERE d.round_id=$1 AND d.kind='REQUEST' ORDER BY d.version DESC LIMIT 1) draft,
   (SELECT p.panel FROM p2_paper_review p WHERE p.round_id=$1 AND p.kind='REQUEST' AND p.status='Verified' ORDER BY p.created_at DESC LIMIT 1) panel,
   (SELECT collection_date::text FROM specimen_round_current WHERE id=$1) round_date,
   ARRAY(SELECT y.d FROM (SELECT DISTINCT ON(f.source) f.collection_date::text d FROM p2_collection_fact f WHERE f.round_id=$1 ORDER BY f.source,f.sequence DESC) y) dates`,[roundId])).rows[0];
 const lab=(await db.query<{dob:string|null;edd:string|null;pregnancy:'Singleton'|'Twins'|null}>(`SELECT left(f.parsed->>'dob',10) dob,COALESCE(l.edd::text,w.draft#>>'{pregnancy,edd}') edd,COALESCE(l.pregnancy,CASE WHEN w.draft#>>'{pregnancy,type}' IN ('Singleton','Twins') THEN w.draft#>>'{pregnancy,type}' END) pregnancy FROM specimen_round_current sr JOIN lab_operational_registration l ON l.case_id=sr.case_id JOIN his_order_current o ON o.round_id=sr.id JOIN his_inbound_file_current f ON f.id=o.inbound_file_id LEFT JOIN p2_workspace w ON w.round_id=sr.id WHERE sr.id=$1 AND l.paper_request AND l.paper_consent ORDER BY (l.round_id=sr.id) DESC,l.created_at DESC LIMIT 1`,[roundId])).rows[0];
 if(lab&&(r.request_mode===null||r.request_mode==='Paper')&&!r.panel&&!r.draft)return {dob:lab.dob,edd:lab.edd,pregnancy:lab.pregnancy,fetalSex:null,dates:[...new Set([...r.dates,...(r.round_date?[r.round_date]:[])])]};
 const paper=r.request_mode==='Paper',pt=paper?r.panel?.pregnancyType:r.draft?.pregnancy?.type??r.panel?.pregnancyType??null;
 // Owner 2026-11-09: a case matched to a PET always has a date of birth (the PET carries it), so a request without one (e.g. the short paper check) is compared with the PET's.
 const petDob=(await db.query<{dob:string|null}>("SELECT left(f.parsed->>'dob',10) dob FROM his_order_current o JOIN his_inbound_file_current f ON f.id=o.inbound_file_id WHERE o.round_id=$1 ORDER BY o.his_received_at DESC LIMIT 1",[roundId])).rows[0]?.dob??null;
 const requestDob:string|null=paper?(r.panel?.dob??null):(r.draft?.patient?.dob??null);
 return {dob:requestDob??petDob,edd:paper?r.panel?.edd??null:r.draft?.pregnancy?.edd??null,pregnancy:pt==='Singleton'||pt==='Twins'?pt:null,fetalSex:paper?r.panel?.fetalSex??null:r.draft?.pregnancy?.fetalSex??r.panel?.fetalSex??null,dates:[...new Set([...r.dates,...(r.round_date?[r.round_date]:[])])]};
}
const cmp=(a:string|null|undefined,b:string|null|undefined):Cmp=>!a||!b?'NOT_AVAILABLE':a===b?'MATCH':'MISMATCH';
const digits=(x:string|null|undefined)=>x?x.replace(/^0+/,''):null;
/** Independent properties for RG-04 / RN-04. The PDF collection date must equal the date of the round the attempt belongs to. */
/** Owner 2026-11-10: "26B261020101-2" is another run of the same sample as "26B261020101-1" (a repeat); the "-N" run suffix does not make it a different sample. */
const runBase=(v:string)=>v.replace(/-\d{1,2}$/,'');
export const labNumberMatches=(lab:string,own:(string|null)[])=>own.some(x=>!!x&&(x===lab||runBase(x)===runBase(lab)));
export function crossCheck(p:Parsed,sys:{hn:string|null;printed_sample_id:string|null;ln_halos:string|null;ln:string},req:RoundRequest,gaTolerance:number):CrossCheck{
 const pdfDate=p.identifiers.collectionDate.value;
 const collectionDate:Cmp=!pdfDate||req.dates.length===0?'NOT_AVAILABLE':req.dates.length>1?'MISMATCH':pdfDate===req.dates[0]?'MATCH':'MISMATCH';
 const pregnancy:Cmp=p.templateKind==='SINGLETON'||p.templateKind==='TWIN'?cmp(p.templateKind==='TWIN'?'Twins':'Singleton',req.pregnancy):'NOT_AVAILABLE';
 let gestationalAge:Cmp='NOT_AVAILABLE';const ga=p.identifiers.gestationalAgeDays.value;
 if(ga!==null&&req.edd&&req.dates.length===1){const expected=280-Math.round((Date.parse(req.edd)-Date.parse(req.dates[0]))/86400000);gestationalAge=Math.abs(expected-ga)<=gaTolerance?'MATCH':'MISMATCH';}
 const lab=p.identifiers.labNumber.value;
 return {hn:cmp(digits(p.identifiers.hn.value),digits(sys.hn)),dob:cmp(p.identifiers.dob.value,req.dob),pregnancy,collectionDate,gestationalAge,
  labNumber:!lab?'NOT_AVAILABLE':labNumberMatches(lab,[sys.printed_sample_id,sys.ln_halos,sys.ln])?'MATCH':'MISMATCH'};
}

export type Candidate={caseId:string;ln:string;hn:string|null;origin:string;lnHalos:string|null;matchedOn:string[];cross:CrossCheck;
 round:{id:string;number:number;state:string;current:boolean;collectionDate:string|null};attempt:{id:string;number:number;state:string;printedSampleId:string|null;latest:boolean};
 /** ส่ง OUT LAB: the attempt is with an outside lab, so the PDF is matched by HN alone. */outLab:boolean};
/** Candidates shown one round/attempt at a time. HN, the lab number or the HIS LN only *finds* rows; none of them links. */
/** `user` null = the system search of P5-A: every non-historical case, so a match hidden by a user's scope can never look unique. */
export async function linkCandidates(db:Queryable,user:Staff|null,p:Parsed,s:ResultSettings):Promise<Candidate[]>{
 const hn=digits(p.identifiers.hn.value),lab=p.identifiers.labNumber.value;
 if(!hn&&!lab)return [];
 const rows=(await db.query<{attempt_id:string;attempt_number:number;attempt_state:string;printed_sample_id:string|null;latest:boolean;round_id:string;round_number:number;round_state:string;collection_date:string|null;case_id:string;current_round_id:string;registration_origin:string;ln:string;ln_halos:string|null;hn:string|null;unit_id:string|null}>(
  `SELECT a.id attempt_id,a.attempt_number,a.state attempt_state,a.printed_sample_id,a.attempt_number=(SELECT max(b.attempt_number) FROM analytical_attempt b WHERE b.round_id=a.round_id) latest,
    r.id round_id,r.round_number,r.state round_state,r.collection_date::text,c.id case_id,c.current_round_id,c.registration_origin,l.ln,n.ln_halos,i.hn,
    (SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=c.id ORDER BY s.unit_id LIMIT 1) unit_id
   FROM analytical_attempt a JOIN specimen_round_current r ON r.id=a.round_id JOIN nipt_case c ON c.id=a.case_id JOIN case_ln l ON l.id=r.case_ln_id
   LEFT JOIN p2_case_identity i ON i.case_id=c.id LEFT JOIN specimen_lab_number n ON n.round_id=r.id
   WHERE c.registration_origin<>'HISTORICAL' AND (ltrim(i.hn,'0')=$1 OR a.printed_sample_id=$2 OR n.ln_halos=$2 OR l.ln=$2 OR n.ln_halos=substring($2 from 1 for 12))
   ORDER BY c.id,r.round_number DESC,a.attempt_number DESC`,[hn,lab])).rows.filter(r=>!user||caseVisible(user,r));
 const reqs=new Map<string,RoundRequest>();
 const out:Candidate[]=[];
 for(const r of rows){
  if(!reqs.has(r.round_id))reqs.set(r.round_id,await roundRequest(db,r.round_id));
  const matchedOn=[digits(r.hn)===hn&&hn?'HN':null,lab&&(r.printed_sample_id===lab||r.ln_halos===lab||(r.ln_halos&&lab.startsWith(r.ln_halos)))?'LAB_NUMBER':null,lab&&r.ln===lab?'HIS_LN':null].filter((x):x is string=>!!x);
  out.push({caseId:r.case_id,ln:r.ln,hn:r.hn,origin:r.registration_origin,lnHalos:r.ln_halos,matchedOn,cross:crossCheck(p,r,reqs.get(r.round_id)!,s.gaToleranceDays),
   round:{id:r.round_id,number:r.round_number,state:r.round_state,current:r.current_round_id===r.round_id,collectionDate:r.collection_date},attempt:{id:r.attempt_id,number:r.attempt_number,state:r.attempt_state,printedSampleId:r.printed_sample_id,latest:r.latest},outLab:r.attempt_state==='SentOutLab'});
 }
 return out;
}

/**
 * Result-release simplification (2026-11-07): the single unambiguous match of a final result. It qualifies only when exactly one candidate
 * matches the HN and the lab number (LN, LN Halos or printed sample ID), is the current round and its latest live attempt,
 * no other case was found, and there is no open report in the series (that would be a revision). DOB, pregnancy, collection date, GA and
 * the file name no longer block the match.
 * It never links or releases by itself: the link still follows the two-person rule enforced by the database.
 */
export function autoMatchCandidate(candidates:Candidate[],o:{kind:string;openRevision:boolean}){
 if(o.kind!=='RESULT'||o.openRevision)return null;
 const clean=candidates.filter(c=>c.round.current&&c.attempt.latest&&!['Superseded','BatchCancelled','Stopped','Cancelled'].includes(c.attempt.state)
  &&crossFailures(c.cross,'RESULT').length===0&&c.cross.labNumber==='MATCH'&&c.matchedOn.includes('HN'));
 const cases=new Set(candidates.map(c=>c.caseId));
 if(cases.size!==1)return null;
 if(clean.length)return clean.length===1?clean[0]:null;
 // ส่ง OUT LAB (Owner 2026-12-23): no clean HN + lab number match, the one case found by HN has its current, latest attempt with an outside lab.
 const out=candidates.filter(c=>c.outLab&&c.round.current&&c.attempt.latest&&c.matchedOn.includes('HN')&&crossFailures(c.cross,'OUTSIDE_LAB').length===0);
 return out.length===1?out[0]:null;
}
export const AUTO_MATCH_REASON='ระบบจับคู่อัตโนมัติ: HN และ LN/LN Halos ตรงกันชัดเจนเพียงรายการเดียว';
export const AUTO_LINK_CONTRACT='P5A-UNIQUE-v1';
export const OUT_LAB_LINK_CONTRACT='OUT-LAB-HN-v1';
export const OUT_LAB_MATCH_REASON='ระบบจับคู่อัตโนมัติ: ตัวอย่างส่ง OUT LAB จับคู่ด้วย HN';
/** ส่ง OUT LAB is in force for an attempt whose newest OUT LAB event is OUT_LAB_SET (marked and not cancelled since). */
export async function outLabMarked(db:Queryable,attemptId:string){
 return (await db.query("SELECT 1 FROM attempt_event e WHERE e.attempt_id=$1 AND e.event_type='OUT_LAB_SET' AND NOT EXISTS(SELECT 1 FROM attempt_event x WHERE x.attempt_id=e.attempt_id AND x.event_type='OUT_LAB_CLEARED' AND x.sequence>e.sequence) LIMIT 1",[attemptId])).rows.length>0;
}
/** The identity keys a final result must match for its attempt: HN alone when the attempt was sent to an outside lab (ส่ง OUT LAB). */
export async function resultLinkKind(db:Queryable,attemptId:string|null):Promise<'RESULT'|'OUTSIDE_LAB'>{
 if(!attemptId)return 'RESULT';
 return (await db.query("SELECT 1 FROM analytical_attempt WHERE id=$1 AND state='SentOutLab'",[attemptId])).rows.length?'OUTSIDE_LAB':'RESULT';
}

// ---------- Import confirmation ----------
type VersionRow={id:string;intake_file_id:string;sha256:string;origin:'EXTERNAL_READYGEN'|'INTERNAL_GENERATED';kind:'RESULT'|'REDRAW_NOTICE'|'UNKNOWN';template_kind:string;template_version:string;parser_version:string;parsed:Parsed;state:string;case_id:string|null;round_id:string|null;attempt_id:string|null;link_mode:string|null;supersedes_id:string|null;revision:unknown;imported_by:string;imported_at:Date;state_changed_at:Date;row_version:number};
async function event(db:Queryable,versionId:string,from:string|null,to:string,actor:string|null,reason:string|null,details:Record<string,unknown>={}){
 await db.query('INSERT INTO result_version_event(version_id,from_state,to_state,actor_id,reason,details) VALUES($1,$2,$3,$4,$5,$6)',[versionId,from,to,actor,reason,JSON.stringify({...details,synthetic:!await operationalWorkflow(db)})]);
}
/** Single place that changes a version: optimistic row_version, append-only event, DB transition guard. */
async function move(db:Queryable,v:VersionRow,to:string,actor:string|null,reason:string|null,patch:Partial<Pick<VersionRow,'case_id'|'round_id'|'attempt_id'|'link_mode'|'supersedes_id'|'revision'>>={},details:Record<string,unknown>={}):Promise<VersionRow>{
 const keys=Object.keys(patch) as (keyof typeof patch)[];
 const sets=keys.map((k,n)=>`${k}=$${n+4}`).join(',');
 const r=(await db.query<VersionRow>(`UPDATE result_report_version SET state=$2,row_version=row_version+1${sets?','+sets:''} WHERE id=$1 AND row_version=$3 RETURNING *`,[v.id,to,v.row_version,...keys.map(k=>k==='revision'&&patch[k]!==null?JSON.stringify(patch[k]):patch[k])])).rows[0];
 if(!r)throw new LabError('VERSION_CONFLICT',409);
 if(to!==v.state)await event(db,v.id,v.state,to,actor,reason,details);
 return r;
}
export async function confirmImport(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'result.import');
 const d=z.strictObject({intakeIds:z.array(uuid).min(1).max(100),acknowledgeNameConflicts:z.array(uuid).max(100).optional()}).parse(input);const out:{intakeId:string;outcome:string;versionId?:string;autoLink?:string}[]=[];
 const ack=new Set(d.acknowledgeNameConflicts??[]),unacknowledged:string[]=[];
 for(const id of [...new Set(d.intakeIds)]){const r=(await db.query<{sha256:string;name:string;job_id:string|null;state:string;container:string|null}>('SELECT sha256,coalesce(member_name,original_name) name,job_id,state,container FROM result_intake_file WHERE id=$1',[id])).rows[0];
  if(r&&r.state==='Parsed'&&r.container!=='ZIP_BATCH'&&!ack.has(id)&&hasConflict(await nameConflicts(db,r.name,r.sha256,r.job_id,id)))unacknowledged.push(id);}
 if(unacknowledged.length)throw new LabError('NAME_CONFLICT_ACK_REQUIRED',409,{intakeIds:unacknowledged});
 for(const id of [...new Set(d.intakeIds)]){
  const r=(await db.query<IntakeRow&{actor_id:string;parser_version:string;fresh:boolean}>("SELECT *,created_at>now()-interval '24 hours' fresh FROM result_intake_file WHERE id=$1 FOR UPDATE",[id])).rows[0];
  if(!r||r.actor_id!==user.id)throw new LabError('NOT_FOUND',404);
  if(r.container==='ZIP_BATCH'||r.state!=='Parsed'){out.push({intakeId:id,outcome:r.state,...(r.duplicate_of?{versionId:r.duplicate_of}:{})});continue;}
  if(!r.fresh){await db.query("UPDATE result_intake_file SET state='Expired',decided_at=now() WHERE id=$1",[id]);out.push({intakeId:id,outcome:'Expired'});continue;}
  const dup=(await db.query<{id:string}>('SELECT id FROM result_report_version WHERE sha256=$1',[r.sha256])).rows[0];
  if(dup){await db.query("UPDATE result_intake_file SET state='Duplicate',duplicate_of=$2,decided_at=now() WHERE id=$1",[id,dup.id]);out.push({intakeId:id,outcome:'Duplicate',versionId:dup.id});continue;}
  const p=r.parsed!,kind=p.templateKind==='REDRAW_NOTICE'?'REDRAW_NOTICE':p.templateKind==='UNKNOWN'?'UNKNOWN':'RESULT';
  await db.query("INSERT INTO file_asset(sha256,byte_size,media_type,storage_key) VALUES($1,$2,$3,$4) ON CONFLICT(sha256) DO NOTHING",[r.sha256,r.byte_size,r.container==='PDF'?'application/pdf':'application/zip',`sha256/${r.sha256.slice(0,2)}/${r.sha256.slice(2,4)}/${r.sha256}`]);
  let v=(await db.query<VersionRow>('INSERT INTO result_report_version(intake_file_id,sha256,kind,template_kind,template_version,parser_version,parsed,imported_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',[id,r.sha256,kind,p.templateKind,p.templateVersion,r.parser_version,JSON.stringify(r.parsed),user.id])).rows[0];
  await event(db,v.id,null,'Imported',user.id,ack.has(id)?'NAME_CONFLICT_ACKNOWLEDGED':null,{source:r.source,nameConflictAcknowledged:ack.has(id)});
  // §5.7: an unsupported template goes Imported → RejectedImport and is kept only as evidence; it can never be linked.
  v=kind==='UNKNOWN'?await move(db,v,'RejectedImport',user.id,'TEMPLATE_UNKNOWN'):await move(db,await move(db,v,'Parsed',user.id,null,{},{parserVersion:p.parserVersion}),'Unlinked',user.id,null);
  await db.query("UPDATE result_intake_file SET state='Imported',decided_at=now() WHERE id=$1",[id]);
  if(r.parent_id)await db.query("UPDATE result_intake_file SET state='Imported',decided_at=now() WHERE id=$1 AND state='Parsed'",[r.parent_id]);
  await audit(db,user,'RESULT_IMPORTED','RESULT_VERSION',v.id,{outcome:v.state});
  // Owner P5-A: a unique clean match is linked by the system (when result_management.linkageMode allows it). Never released or sent.
  const auto=v.kind==='RESULT'?await tryAutoLink(db,user,v.id):null;if(auto?.linked)v=auto.version;
  out.push({intakeId:id,outcome:v.state,versionId:v.id,...(auto?{autoLink:auto.linked?'LINKED':auto.reason}:{})});
 }
 return out;
}

// ---------- Linkage (manual reviewed, two people) ----------
async function versionOf(db:Queryable,id:string,lock=false){const v=(await db.query<VersionRow>(`SELECT * FROM result_report_version WHERE id=$1${lock?' FOR UPDATE':''}`,[uuid.parse(id)])).rows[0];if(!v)throw new LabError('NOT_FOUND',404);return v;}
/** Lock order of Plan §3.6 / §11.5, shared with P4: LN → Case → Specimen round → Attempt → Report version(s). */
async function lockChain(db:Queryable,roundId:string,attemptId:string|null,versionIds:string[]){
 const r=(await db.query<{ln:string;case_id:string}>('SELECT l.ln,r.case_id FROM specimen_round_current r JOIN case_ln l ON l.id=r.case_ln_id WHERE r.id=$1',[roundId])).rows[0];if(!r)throw new LabError('NOT_FOUND',404);
 await lockLn(db,r.ln);await db.query('SELECT id FROM nipt_case WHERE id=$1 FOR UPDATE',[r.case_id]);await db.query('SELECT id FROM specimen_round WHERE id=$1 FOR UPDATE',[roundId]);
 if(attemptId)await db.query('SELECT id FROM analytical_attempt WHERE id=$1 FOR UPDATE',[attemptId]);
 for(const id of [...versionIds].sort())await db.query('SELECT id FROM result_report_version WHERE id=$1 FOR UPDATE',[id]);
}
const openProposal=async(db:Queryable,versionId:string)=>(await db.query<{id:string;actor_id:string;case_id:string;round_id:string;attempt_id:string|null;revision:unknown;name_review:string|null;reason:string;cross_check:CrossCheck;created_at:Date}>(
 "SELECT * FROM result_link_event e WHERE e.version_id=$1 AND e.event='PROPOSED' AND NOT EXISTS(SELECT 1 FROM result_link_event x WHERE x.version_id=e.version_id AND x.event IN ('APPROVED','REJECTED','UNLINKED') AND x.sequence>e.sequence) ORDER BY e.sequence DESC LIMIT 1",[versionId])).rows[0]??null;
async function targetOf(db:Queryable,user:Staff,v:VersionRow,roundId:string,attemptId:string|null){
 const t=(await db.query<{round_id:string;case_id:string;attempt_round:string|null;unit_id:string|null;registration_origin:string;hn:string|null;printed_sample_id:string|null;ln_halos:string|null;ln:string}>(
  `SELECT r.id round_id,r.case_id,(SELECT a.round_id FROM analytical_attempt a WHERE a.id=$2) attempt_round,(SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=r.case_id ORDER BY s.unit_id LIMIT 1) unit_id,c.registration_origin,i.hn,
   (SELECT a.printed_sample_id FROM analytical_attempt a WHERE a.id=$2) printed_sample_id,n.ln_halos,l.ln
   FROM specimen_round_current r JOIN nipt_case c ON c.id=r.case_id JOIN case_ln l ON l.id=r.case_ln_id LEFT JOIN p2_case_identity i ON i.case_id=c.id LEFT JOIN specimen_lab_number n ON n.round_id=r.id WHERE r.id=$1`,[roundId,attemptId])).rows[0];
 if(!t||!caseVisible(user,t))throw new LabError('NOT_FOUND',404);
 if(t.registration_origin==='HISTORICAL')throw new LabError('HISTORICAL_LINK_PROHIBITED',409);
 if(v.kind==='RESULT'&&!attemptId)throw new LabError('ATTEMPT_REQUIRED_FOR_RESULT',422);
 if(attemptId&&t.attempt_round!==roundId)throw new LabError('ATTEMPT_NOT_IN_ROUND',422);
 return t;
}
const openInSeries=async(db:Queryable,v:VersionRow,roundId:string)=>(await db.query<{id:string}>("SELECT id FROM result_report_version WHERE round_id=$1 AND kind=$2 AND id<>$3 AND state IN ('LinkConflict','Linked','ValidationBlocked','PendingCertification')",[roundId,v.kind,v.id])).rows[0]??null;
async function versionNameConflicts(db:Queryable,v:VersionRow){const i=(await db.query<{name:string}>('SELECT coalesce(member_name,original_name) name FROM result_intake_file WHERE id=$1',[v.intake_file_id])).rows[0];return (await nameConflicts(db,i.name,v.sha256,null,v.intake_file_id)).versions;}
const revisionSchema=z.strictObject({receivedDate:date,requestedBy:z.string().trim().min(2).max(120).refine(x=>!/\d{13}/.test(x),'REASON_TEXT_INVALID'),reason:reasonText});
export async function proposeLink(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 const d=z.strictObject({versionId:uuid,roundId:uuid,attemptId:uuid.nullable(),reason:reasonText,expectedRowVersion:rowVersion,revision:revisionSchema.nullable().optional(),nameReview:z.enum(['NEW_REPORT','REVISION']).optional()}).parse(input);
 need(user,'result.link.manual','propose');
 const v=await versionOf(db,d.versionId,true);if(v.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 if(v.state!=='Unlinked')throw new LabError('LINK_REQUIRES_UNLINKED',409);
 const t=await targetOf(db,user,v,d.roundId,d.attemptId);
 const open=await openInSeries(db,v,d.roundId);
 const conflict=await versionNameConflicts(db,v);
 if(conflict.length&&!d.nameReview)throw new LabError('NAME_REVIEW_REQUIRED',409,{versionIds:conflict.map(c=>c.id)});
 if(d.nameReview==='REVISION'&&!d.revision)throw new LabError('REVISION_DETAILS_REQUIRED',409,{openVersionId:open?.id??null});
 if(d.nameReview==='NEW_REPORT'&&d.revision)throw new LabError('NAME_REVIEW_MISMATCH',422);
 if(open&&!d.revision)throw new LabError('REVISION_DETAILS_REQUIRED',409,{openVersionId:open.id});
 if(!open&&d.revision)throw new LabError('NO_VERSION_TO_REVISE',409);
 const cross=crossCheck(v.parsed,t,await roundRequest(db,d.roundId),(await resultSettings(db)).gaToleranceDays);
 await db.query("INSERT INTO result_link_event(version_id,event,case_id,round_id,attempt_id,reason,cross_check,revision,name_review,actor_id) VALUES($1,'PROPOSED',$2,$3,$4,$5,$6,$7,$8,$9)",[v.id,t.case_id,d.roundId,d.attemptId,d.reason,JSON.stringify(cross),d.revision?JSON.stringify(d.revision):null,conflict.length?d.nameReview:null,user.id]);
 await audit(db,user,'RESULT_LINK_PROPOSED','RESULT_VERSION',v.id,{outcome:'PROPOSED'});
 return {cross};
}
// ---------- P5-A system link (Owner 2026-10-18, migration 100) ----------
const seriesExists=async(db:Queryable,kind:string,roundId:string,versionId:string)=>(await db.query('SELECT 1 FROM result_report_version WHERE round_id=$1 AND kind=$2 AND id<>$3 LIMIT 1',[roundId,kind,versionId])).rows.length>0;
// Any human linkage decision on this version (a proposal, a rejection or an unlink) keeps it manual for good.
const humanDecided=async(db:Queryable,versionId:string)=>(await db.query("SELECT 1 FROM result_link_event WHERE version_id=$1 AND event IN ('PROPOSED','REJECTED','UNLINKED') LIMIT 1",[versionId])).rows.length>0;
async function systemMatch(db:Queryable,v:VersionRow,s:ResultSettings){
 const candidates=await linkCandidates(db,null,v.parsed,s),conflicts=(await versionNameConflicts(db,v)).length;
 const series=candidates[0]?await seriesExists(db,v.kind,candidates[0].round.id,v.id):false;
 const targets=(await db.query<MigrationPdfTarget>(`SELECT m.id "recordId",m.case_id "caseId",m.round_id "roundId",m.attempt_id "attemptId",m.ln,m.ln_halos "lnHalos",a.sample_raw "sampleRaw",a.attempt_number "attemptNumber",i.hn,(a.is_current AND c.current_round_id=m.round_id) current,(a.advice_status='QUALIFIED') qualified FROM migration_record m JOIN migration_analysis a ON a.record_id=m.id AND a.attempt_id=m.attempt_id JOIN nipt_case c ON c.id=m.case_id JOIN p2_case_identity i ON i.case_id=m.case_id WHERE a.is_current AND a.classification='ANALYSIS'`)).rows;
 const lab=v.parsed.identifiers.labNumber.value,named=targets.filter(t=>t.sampleRaw.trim()===lab),names=await currentPatientNames(db,named.map(t=>t.caseId));
 const fileName=(await db.query<{name:string}>('SELECT coalesce(member_name,original_name) name FROM result_intake_file WHERE id=$1',[v.intake_file_id])).rows[0]?.name??null;
 const verdict=matchMigrationPdf(v.parsed,named.map(t=>({...t,patientName:names.get(t.caseId)??null})),fileName),migrationMatch=verdict.match;
 const migrationCandidate=migrationMatch&&v.kind==='RESULT'&&!conflicts&&!series?candidates.find(c=>c.caseId===migrationMatch.caseId&&c.round.id===migrationMatch.roundId&&c.attempt.id===migrationMatch.attemptId):null;
 let match=migrationCandidate??autoMatchCandidate(candidates,{kind:v.kind,openRevision:series});let migrationBlock:string|null=null;
 // A migrated historical attempt links automatically only through the exact identity contract above (content + file name + PET name);
 // the ordinary auto-match must not be able to bypass a conflicting or unverified identity.
 if(match&&!migrationCandidate&&(await db.query('SELECT 1 FROM migration_analysis WHERE attempt_id=$1',[match.attempt.id])).rows.length){match=null;migrationBlock=verdict.identity?verdict.reason:'MIGRATION_EXACT_MATCH_REQUIRED';}
 const reason=match?null:migrationBlock??(!candidates.length?'NO_CANDIDATE':conflicts?'NAME_CONFLICT':series?'SERIES_NOT_EMPTY':new Set(candidates.map(c=>c.caseId)).size>1?'AMBIGUOUS_CASES':'NOT_A_CLEAN_MATCH');
 return {candidates,match,reason,migrationMatched:!!migrationCandidate};
}
/**
 * Links a final result to its single clean match without a second person (Owner P5-A). The matching contract is the tested
 * autoMatchCandidate; it is evaluated again after the LN → round → attempt → version locks, and the DB trigger of migration 100
 * re-checks the target (current round, latest attempt, empty series, no human decision). Evidence is kept on the AUTO_LINKED event.
 * It does not review, certify or release, and nothing reaches HIS from here.
 */
export async function autoLinkUnique(db:Queryable,actor:Staff,versionId:string,options:{migrationOnly?:boolean}={}):Promise<{linked:true;version:VersionRow}|{linked:false;reason:string}>{
 const s=await resultSettings(db);
 let v=await versionOf(db,versionId);
 if(v.kind!=='RESULT')return {linked:false,reason:'NOT_A_FINAL_RESULT'};
 if(v.state!=='Unlinked')return {linked:false,reason:'NOT_UNLINKED'};
 if(await humanDecided(db,v.id))return {linked:false,reason:'HUMAN_DECISION_EXISTS'};
 const before=await systemMatch(db,v,s);if(options.migrationOnly&&!before.migrationMatched)return {linked:false,reason:'MIGRATION_EXACT_MATCH_REQUIRED'};if(!before.match)return {linked:false,reason:before.reason!};
 await lockChain(db,before.match.round.id,before.match.attempt.id,[v.id]);
 v=await versionOf(db,v.id,true);if(v.state!=='Unlinked')return {linked:false,reason:'NOT_UNLINKED'};
 const now=await systemMatch(db,v,s),m=now.match;
 if(options.migrationOnly&&!now.migrationMatched)return {linked:false,reason:'MIGRATION_EXACT_MATCH_REQUIRED'};
 if(!m)return {linked:false,reason:now.reason!};
 if(m.round.id!==before.match.round.id||m.attempt.id!==before.match.attempt.id)return {linked:false,reason:'CHANGED_DURING_LINK'};
 const contract=now.migrationMatched?'MIGRATION-EXACT-CONTENT-v1':m.outLab?OUT_LAB_LINK_CONTRACT:AUTO_LINK_CONTRACT,linkReason=now.migrationMatched?'จับคู่ PDF กับหมายเลขตัวอย่างและ HN ตรงเพียงรายการเดียวตามหลักฐานย้ายระบบ':m.outLab?OUT_LAB_MATCH_REASON:AUTO_MATCH_REASON;
 const evidence={contract,candidates:1,candidateRows:now.candidates.length,matchedOn:m.matchedOn,cross:m.cross,parserVersion:v.parser_version,sha256:v.sha256,gaToleranceDays:s.gaToleranceDays};
 await db.query("INSERT INTO result_link_event(version_id,event,mode,case_id,round_id,attempt_id,outcome,reason,cross_check,match_evidence,actor_id) VALUES($1,'AUTO_LINKED','AUTO_UNIQUE',$2,$3,$4,'Linked',$5,$6,$7,$8)",
  [v.id,m.caseId,m.round.id,m.attempt.id,linkReason,JSON.stringify(m.cross),JSON.stringify(evidence),actor.id]);
 v=await move(db,v,'Linked',actor.id,'AUTO_LINKED_UNIQUE',{case_id:m.caseId,round_id:m.round.id,attempt_id:m.attempt.id,link_mode:'AUTO_UNIQUE'},{contract});
 await audit(db,actor,'RESULT_AUTO_LINKED','RESULT_VERSION',v.id,{outcome:'Linked',reasonCode:contract});
 return {linked:true,version:await validate(db,actor,v)};
}
const AUTO_LINK_REFUSALS=/^(AUTO_LINK_[A-Z_]+|LINK_PROPOSAL_OPEN|VERSION_CONFLICT)$/;
/** The import never fails because a system link lost a race: the version simply stays Unlinked for manual review. */
async function tryAutoLink(db:Queryable,actor:Staff,versionId:string){
 // Always called inside the import transaction (Results API withTransaction); outside one the system link is skipped, never half-done.
 try{await db.query('SAVEPOINT p5a_auto_link');}catch{await audit(db,actor,'RESULT_AUTO_LINK_SKIPPED','RESULT_VERSION',versionId,{outcome:'Unlinked',reasonCode:'TRANSACTION_REQUIRED'});return {linked:false as const,reason:'TRANSACTION_REQUIRED'};}
 try{const r=await autoLinkUnique(db,actor,versionId);await db.query('RELEASE SAVEPOINT p5a_auto_link');
  if(!r.linked&&r.reason!=='LINKAGE_MODE_MANUAL')await audit(db,actor,'RESULT_AUTO_LINK_SKIPPED','RESULT_VERSION',versionId,{outcome:'Unlinked',reasonCode:r.reason});
  return r;}
 catch(e){
  const code=e instanceof LabError?e.code:(e as {code?:string}).code==='23505'?'AUTO_LINK_CONCURRENT_SERIES':e instanceof Error?e.message:'';
  if(!AUTO_LINK_REFUSALS.test(code)&&code!=='AUTO_LINK_CONCURRENT_SERIES')throw e;
  await db.query('ROLLBACK TO SAVEPOINT p5a_auto_link');await db.query('RELEASE SAVEPOINT p5a_auto_link');
  await audit(db,actor,'RESULT_AUTO_LINK_SKIPPED','RESULT_VERSION',versionId,{outcome:'Unlinked',reasonCode:code});
  return {linked:false as const,reason:code};
 }
}
/** P5-A one-click proposal of the unambiguous match; the second person still approves (result_link_event two-person trigger). */
export async function proposeAutoMatch(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 const d=z.strictObject({versionId:uuid,expectedRowVersion:rowVersion}).parse(input);
 need(user,'result.link.manual','propose');
 const v=await versionOf(db,d.versionId);if(v.state!=='Unlinked')throw new LabError('LINK_REQUIRES_UNLINKED',409);
 if(v.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 // Since 2026-11-07 a unique clean match links by itself whatever result_management.linkageMode says.
 const r=await tryAutoLink(db,user,v.id);if(!r.linked)throw new LabError('AUTO_MATCH_NOT_UNAMBIGUOUS',409,{reason:r.reason});
 return {outcome:r.version.state,autoLinked:true};
}
export async function decideLink(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 const d=z.strictObject({versionId:uuid,decision:z.enum(['APPROVE','REJECT']),reason:reasonText,expectedRowVersion:rowVersion,sameConfirmed:z.boolean().optional()}).parse(input);
 const pre=await versionOf(db,d.versionId);const p=await openProposal(db,pre.id);if(!p)throw new LabError('LINK_PROPOSAL_REQUIRED',409);
 // OD-04 point 4 / D-18: manual identity linkage keeps two people even though review and certification may be one person.
 if(!authorize(user,'result.link.manual',{actorId:p.actor_id},'approve'))throw new LabError('FORBIDDEN',403);
 if(d.decision==='REJECT'){await versionOf(db,pre.id,true);await db.query("INSERT INTO result_link_event(version_id,event,reason,actor_id) VALUES($1,'REJECTED',$2,$3)",[pre.id,d.reason,user.id]);await audit(db,user,'RESULT_LINK_REJECTED','RESULT_VERSION',pre.id,{outcome:'REJECTED'});return {outcome:'REJECTED'};}
 const open=await openInSeries(db,pre,p.round_id);
 await lockChain(db,p.round_id,p.attempt_id,[pre.id,...(open?[open.id]:[])]);
 let v=await versionOf(db,pre.id,true);if(v.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);if(v.state!=='Unlinked')throw new LabError('LINK_REQUIRES_UNLINKED',409);
 if(!!open!==!!p.revision)throw new LabError('SERIES_CHANGED_SINCE_PROPOSAL',409);
 const t=await targetOf(db,user,v,p.round_id,p.attempt_id);
 const cross=crossCheck(v.parsed,t,await roundRequest(db,p.round_id),(await resultSettings(db)).gaToleranceDays);
 const bad=d.sameConfirmed?[]:crossFailures(cross,v.kind==='REDRAW_NOTICE'?'REDRAW_NOTICE':await resultLinkKind(db,p.attempt_id));const outcome=bad.length?'LinkConflict':'Linked';
 await db.query("INSERT INTO result_link_event(version_id,event,case_id,round_id,attempt_id,outcome,reason,cross_check,revision,name_review,actor_id) VALUES($1,'APPROVED',$2,$3,$4,$5,$6,$7,$8,$9,$10)",[v.id,p.case_id,p.round_id,p.attempt_id,outcome,d.reason,JSON.stringify(cross),p.revision?JSON.stringify(p.revision):null,p.name_review,user.id]);
 if(open){const o=await versionOf(db,open.id,true);await move(db,o,'Superseded',user.id,'REVISION_LINKED',{},{supersededBy:v.id});}
 v=await move(db,v,outcome,user.id,bad.length?`CROSS_CHECK_${bad.join('_').toUpperCase()}`:null,{case_id:p.case_id,round_id:p.round_id,attempt_id:p.attempt_id,link_mode:'MANUAL_REVIEWED',...(open?{supersedes_id:open.id,revision:p.revision}:{})});
 await audit(db,user,'RESULT_LINK_APPROVED','RESULT_VERSION',v.id,{outcome});
 if(outcome==='Linked')v=await validate(db,user,v);
 return {outcome:v.state,cross};
}
export async function unlinkVersion(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);const d=z.strictObject({versionId:uuid,reason:reasonText,expectedRowVersion:rowVersion}).parse(input);
 need(user,'result.link.manual','approve');
 const pre=await versionOf(db,d.versionId);if(!pre.round_id||!['LinkConflict','Linked','ValidationBlocked','PendingCertification'].includes(pre.state))throw new LabError('UNLINK_NOT_ALLOWED',409);
 if(pre.supersedes_id)throw new LabError('UNLINK_REVISION_PROHIBITED',409);
 await lockChain(db,pre.round_id,pre.attempt_id,[pre.id]);const v=await versionOf(db,pre.id,true);if(v.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 await db.query("INSERT INTO result_link_event(version_id,event,case_id,round_id,attempt_id,reason,actor_id) VALUES($1,'UNLINKED',$2,$3,$4,$5,$6)",[v.id,v.case_id,v.round_id,v.attempt_id,d.reason,user.id]);
 await move(db,v,'Unlinked',user.id,'UNLINKED',{case_id:null,round_id:null,attempt_id:null,link_mode:null});
 await audit(db,user,'RESULT_UNLINKED','RESULT_VERSION',v.id,{outcome:'Unlinked'});return {outcome:'Unlinked'};
}

// ---------- Gates ----------
/** Shared with releaseReviewed(): the review is current only when recorded after the latest approving link event (parameter $1 = version id). */
const REVIEW_CURRENT_SQL="EXISTS(SELECT 1 FROM result_review w WHERE w.version_id=$1 AND w.created_at>=(SELECT max(e.created_at) FROM result_link_event e WHERE e.version_id=$1 AND e.event IN ('APPROVED','AUTO_LINKED','FROZEN_EXPORT_LINKED')))";
const OPEN_PROPOSAL_SQL="EXISTS(SELECT 1 FROM result_link_event e WHERE e.version_id=$1 AND e.event='PROPOSED' AND NOT EXISTS(SELECT 1 FROM result_link_event y WHERE y.version_id=e.version_id AND y.event IN ('APPROVED','REJECTED','UNLINKED') AND y.sequence>e.sequence))";
async function gateFor(db:Queryable,v:VersionRow,purpose:Purpose,certifierId?:string):Promise<GateDecision|null>{
 if(!v.round_id||v.kind==='UNKNOWN')return null;
 const s=await resultSettings(db),operational=await operationalWorkflow(db),qc5=operational?(await db.query<{id:string;no_call_valid:boolean}>('SELECT id,task1_no_call_qc5_valid(q) no_call_valid FROM result_qc5_review q WHERE version_id=$1 AND report_sha256=$2 AND attempt_id IS NOT DISTINCT FROM $3',[v.id,v.sha256,v.attempt_id])).rows[0]:null,operationalReviewed=!!qc5;
 const templateApproved=operational?operationalReviewed:s.picVersion!=='unvalidated'&&!v.template_version.includes('UNAPPROVED');
 const x=(await db.query<{open_proposal:boolean;latest:boolean;active_release:boolean;reviewed:boolean;redraw_at:Date|null;certifier:boolean;unit_id:string|null}>(
  `SELECT ${OPEN_PROPOSAL_SQL} open_proposal,
   NOT EXISTS(SELECT 1 FROM result_report_version o WHERE o.round_id=$2 AND o.kind=$3 AND o.id<>$1 AND o.state IN ('LinkConflict','Linked','ValidationBlocked','PendingCertification','CertifiedReleased') AND o.imported_at>$4) latest,
   EXISTS(SELECT 1 FROM result_release r WHERE r.round_id=$2 AND r.kind=$3 AND r.state='Active' AND r.version_id<>$1) active_release,
   ${REVIEW_CURRENT_SQL} reviewed,
   (SELECT min(d.requested_at) FROM redraw_request d WHERE d.source_round_id=$2 AND d.state IN ('Requested','Completed')) redraw_at,
   EXISTS(SELECT 1 FROM role_assignment a WHERE a.user_id=$5 AND (a.role IN ('APP_ADMIN','LAB_STAFF') OR (a.role='LAB_CERTIFIER' AND a.approved_by IS NOT NULL)) AND a.effective_from<=now() AND (a.expires_at IS NULL OR a.expires_at>now())) certifier,
   (SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=$6 ORDER BY s.unit_id LIMIT 1) unit_id`,
  [v.id,v.round_id,v.kind,v.imported_at,certifierId??null,v.case_id])).rows[0];
 const t=(await db.query<{hn:string|null;printed_sample_id:string|null;ln_halos:string|null;ln:string}>('SELECT i.hn,(SELECT a.printed_sample_id FROM analytical_attempt a WHERE a.id=$2) printed_sample_id,n.ln_halos,l.ln FROM specimen_round_current r JOIN case_ln l ON l.id=r.case_ln_id LEFT JOIN p2_case_identity i ON i.case_id=r.case_id LEFT JOIN specimen_lab_number n ON n.round_id=r.id WHERE r.id=$1',[v.round_id,v.attempt_id])).rows[0];
 const req=await roundRequest(db,v.round_id),cross=crossCheck(v.parsed,t,req,s.gaToleranceDays);
 const issues=(await db.query<{n:number;revoked:boolean}>("SELECT (SELECT count(*) FROM his_intake_issue i WHERE i.case_id=$1 AND i.state IN ('Open','Proposed'))::int n,EXISTS(SELECT 1 FROM p2_revocation r WHERE r.case_id=$1) revoked",[v.case_id])).rows[0];
 const reviewed=x.reviewed&&!x.open_proposal;
 if(v.kind==='REDRAW_NOTICE')return decideGate(noticePredicates({templateApproved,linked:!!v.link_mode&&['Linked','ValidationBlocked','PendingCertification','CertifiedReleased'].includes(v.state),openProposal:x.open_proposal,cross,redrawForRound:x.redraw_at!==null,redrawRequestedAt:x.redraw_at,importedAt:v.imported_at,
  openIdentityIssues:issues.n,consentRevoked:issues.revoked,versionState:v.state,latestInSeries:x.latest,reviewedCurrent:reviewed}),'RN');
 const migration=await migrationResultEvidence(db,v.id);
 // A report NIPT-CBH generated from a confirmed HALOS row is judged on that evidence even when a legacy migration_record exists for the same attempt.
 const halosOwned=operational?await halosReportEvidence(db,v.id):null;
 if(migration.migrated&&!halosOwned&&!(isNoCallReport(v.parsed)&&qc5?.no_call_valid)){
 const held=(await db.query<{hold:boolean}>("SELECT COALESCE((SELECT event_type='HOLD_SET' FROM attempt_event WHERE attempt_id=$1 AND event_type IN ('HOLD_SET','HOLD_RELEASED') ORDER BY sequence DESC LIMIT 1),false) hold",[v.attempt_id])).rows[0]?.hold??true;
 return {...decideGate(migrationPredicates({current:migration.current,reviewed:migration.reviewed,identity:migration.current&&issues.n===0&&!Object.values(cross).includes('MISMATCH'),readable:missingRequired(v.parsed).length===0,linked:!!v.link_mode,latest:x.latest&&!x.active_release,hold:held,revoked:issues.revoked,certifier:x.certifier,openProposal:x.open_proposal,versionOpen:['Linked','ValidationBlocked','PendingCertification'].includes(v.state)},purpose),'RG'),ruleVersion:'MIGRATION-HISTORICAL-OFFICIAL-PDF-20261026'};
 }
 const a=(await attemptFacts(db,'a.id=$1',[v.attempt_id]))[0];if(!a)throw new LabError('NOT_FOUND',404);
 const cf=commonFacts(a);
 const y=(await db.query<{open_repeat:boolean;qc1_accepted:boolean;non_measured:boolean;batch_cancelled:boolean}>(
  `SELECT EXISTS(SELECT 1 FROM repeat_work_order o WHERE o.round_id=$2 AND o.state IN ('RepeatRequested','RepeatPendingBatch','RepeatInProgress')) open_repeat,
   COALESCE((SELECT q.decision='Accepted' FROM attempt_stage_qc q WHERE q.attempt_id=$1 AND q.stage='QC1' ORDER BY q.decided_at DESC LIMIT 1),false) qc1_accepted,
   EXISTS(SELECT 1 FROM lab_slot_assignment s JOIN lab_slot_disposition d ON d.batch_id=s.batch_id AND d.slot_number=s.slot_number AND d.stage='QC1' WHERE s.attempt_id=$1 AND s.removed_at IS NULL) non_measured,
   EXISTS(SELECT 1 FROM lab_slot_assignment s WHERE s.attempt_id=$1 AND s.removed_reason='BATCH_CANCELLED') batch_cancelled`,[v.attempt_id,v.round_id])).rows[0];
 const latestAttempt=(await db.query<{n:number}>('SELECT max(attempt_number)::int n FROM analytical_attempt WHERE round_id=$1',[v.round_id])).rows[0].n===a.attempt_number;
 const halos=operational?await halosReportEvidence(db,v.id):null;
 const evidence=halos?{current:true,reason:null,analysisAccepted:true,finalQcAccepted:halos.reviewed}:await attemptEvidence(db,a.attempt_id);
 return decideGate(resultPredicates({templateKind:v.template_kind as 'SINGLETON'|'TWIN',templateApproved,missing:missingRequired(v.parsed),pdfQc:v.parsed.results.qc.value,noCall:isNoCallReport(v.parsed),noCallReviewed:qc5?.no_call_valid===true,
  linked:!!v.link_mode&&['Linked','ValidationBlocked','PendingCertification','CertifiedReleased'].includes(v.state),linkMode:v.link_mode as 'MANUAL_REVIEWED'|'AUTO_UNIQUE'|'FROZEN_EXPORT'|null,openProposal:x.open_proposal,cross,
  ...(v.origin==='INTERNAL_GENERATED'?{internal:{current:(await db.query<{ok:boolean}>('SELECT task3_internal_version_current($1) ok',[v.id])).rows[0].ok}}:{}),
  attemptState:a.attempt_state,attemptIsLatest:latestAttempt,hold:a.hold,qc1Accepted:y.qc1_accepted,nonMeasuredQc1:halos?false:y.non_measured,batchCancelled:y.batch_cancelled||a.attempt_state==='BatchCancelled',activeSlot:!!halos||a.slot_batch_id!==null,
  upstreamCurrent:evidence.current,upstreamReason:evidence.reason,analysisAccepted:evidence.analysisAccepted,finalQcAccepted:evidence.finalQcAccepted,
  isCurrentRound:cf.isCurrentRound,roundState:cf.roundState,roundNumber:cf.roundNumber,openRepeat:y.open_repeat,openIdentityIssues:cf.openIdentityIssues,clinicalState:halos?'Pass':operational?((await db.query<{ready:boolean}>('SELECT p2_clinical_ready($1) OR lab_owner_paper_ready($1) ready',[v.round_id])).rows[0]?.ready?'Pass':'PendingClinicalReview'):cf.clinicalState,consentRevoked:cf.consentRevoked,eqa:cf.eqa===true,consent:halos?'PAPER_SELECTED':cf.consentRoundEvidence,
  pregnancy:req.pregnancy,sexPreference:req.fetalSex,sexShown:v.parsed.results.fetalSex.value!==null,versionState:v.state,latestInSeries:x.latest,activeReleaseInSeries:x.active_release,reviewedCurrent:reviewed,certifierRoleActive:x.certifier,operationalReviewed,paperDisclosureReviewed:!!halos&&operationalReviewed,outLab:a.attempt_state==='SentOutLab'||(a.attempt_state==='Final'&&await outLabMarked(db,a.attempt_id))},purpose),'RG');
}
async function recordGate(db:Queryable,v:VersionRow,g:GateDecision,purpose:Purpose,outcome:'BLOCKED'|'PENDING_CERTIFICATION'|'RELEASE_HOLD'|'CERTIFIED_RELEASED',actor:string|null,key:string|null){
 await db.query('INSERT INTO result_gate_evaluation(version_id,gate,purpose,rule_version,predicates,eligible,outcome,actor_id,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[v.id,g.gate,purpose,g.ruleVersion,JSON.stringify(g.predicates),g.eligible,outcome,actor,key]);
}
/** Validation (§5.7): Linked → PendingCertification only when every RG/RN predicate except the certifier's own passes. */
async function validate(db:Queryable,user:Staff|null,v:VersionRow){
 const g=(await gateFor(db,v,'VALIDATION'))!;const target=g.eligible?'PendingCertification':'ValidationBlocked';
 await recordGate(db,v,g,'VALIDATION',g.eligible?'PENDING_CERTIFICATION':'BLOCKED',user?.id??null,null);
 return v.state===target?v:move(db,v,target,user?.id??null,g.eligible?null:g.failed[0]??g.pending[0]??null,{},{failed:g.failed.length,pending:g.pending.length});
}
export async function revalidate(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'result.review');const d=z.strictObject({versionId:uuid,expectedRowVersion:rowVersion}).parse(input);
 const pre=await versionOf(db,d.versionId);if(!pre.round_id||!['Linked','ValidationBlocked','PendingCertification'].includes(pre.state))throw new LabError('VALIDATION_REQUIRES_LINKED',409);
 await lockChain(db,pre.round_id,pre.attempt_id,[pre.id]);const v=await versionOf(db,pre.id,true);if(v.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 const after=await validate(db,user,v);await audit(db,user,'RESULT_REVALIDATED','RESULT_VERSION',v.id,{outcome:after.state});return {outcome:after.state};
}
/**
 * One-time backlog script (Task 8, spec 5.6). READ ONLY: no lock, no insert, no update. What autoLinkUnique + validate would do with this
 * version right now: the single clean match (if any), whether a person already decided (the DB would refuse the system link) and the gate
 * the result would meet once linked. The gate of a not-yet-linked version is evaluated on a copy that already carries the match.
 */
export async function backlogRelinkPreview(db:Queryable,user:Staff,versionId:string){
 need(user,'result.review','read');
 const s=await resultSettings(db),v=await versionOf(db,versionId),human=await humanDecided(db,v.id);
 if(v.state==='Unlinked'||v.state==='LinkConflict'){
  const sm=await systemMatch(db,v,s),m=sm.match;
  const series=m?await seriesExists(db,v.kind,m.round.id,v.id):false;
  if(!m||series)return {roundId:m?.round.id??null,match:m?{hn:m.hn,ln:m.ln,lnHalos:m.lnHalos,rule:m.matchedOn.join('+'),contract:sm.migrationMatched?'MIGRATION-EXACT-CONTENT-v1':AUTO_LINK_CONTRACT}:null,reason:m?'SERIES_NOT_EMPTY':sm.reason,humanDecided:human,gate:null};
  const copy:VersionRow={...v,state:'Linked',case_id:m.caseId,round_id:m.round.id,attempt_id:m.attempt.id,link_mode:'AUTO_UNIQUE'};
  const g=await gateFor(db,copy,'VALIDATION');
  return {roundId:m.round.id,match:{hn:m.hn,ln:m.ln,lnHalos:m.lnHalos,rule:m.matchedOn.join('+'),contract:sm.migrationMatched?'MIGRATION-EXACT-CONTENT-v1':AUTO_LINK_CONTRACT},reason:human?'HUMAN_DECISION_EXISTS':null,humanDecided:human,gate:g?{failed:g.failed,pending:g.pending,eligible:g.eligible}:null};
 }
 const g=v.round_id?await gateFor(db,v,'VALIDATION'):null;
 return {roundId:v.round_id,match:null,reason:null,humanDecided:human,gate:g?{failed:g.failed,pending:g.pending,eligible:g.eligible}:null};
}
/** One-time backlog script: re-run the validation gate of an already linked version under the acting operator. Never reviews, certifies or sends. */
export async function backlogRevalidate(db:Queryable,actor:Staff,versionId:string):Promise<string>{
 need(actor,'result.review');
 const pre=await versionOf(db,versionId);
 if(!pre.round_id||!['Linked','ValidationBlocked'].includes(pre.state))return pre.state;
 await lockChain(db,pre.round_id,pre.attempt_id,[pre.id]);
 return (await validate(db,actor,await versionOf(db,pre.id,true))).state;
}
export async function recordReview(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 const d=z.strictObject({versionId:uuid,valuesMatchPdf:z.literal(true),abnormalAcknowledged:z.boolean(),note:reviewNote.optional(),expectedRowVersion:rowVersion}).parse(input);
 need(user,'result.review');
 const pre=await versionOf(db,d.versionId);if(!pre.round_id||!['Linked','ValidationBlocked','PendingCertification'].includes(pre.state))throw new LabError('REVIEW_REQUIRES_LINKED',409);
 if(pre.parsed.abnormal&&!d.abnormalAcknowledged)throw new LabError('ABNORMAL_ACK_REQUIRED',422);
 await lockChain(db,pre.round_id,pre.attempt_id,[pre.id]);const v=await versionOf(db,pre.id,true);if(v.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 await db.query('INSERT INTO result_review(version_id,reviewer_id,values_match_pdf,abnormal_acknowledged,note,row_version) VALUES($1,$2,true,$3,$4,$5)',[v.id,user.id,d.abnormalAcknowledged,d.note||null,v.row_version]);
 const after=await validate(db,user,v);await audit(db,user,'RESULT_REVIEWED','RESULT_VERSION',v.id,{outcome:after.state});return {outcome:after.state};
}

/** Authorized QC5 review binds the exact immutable PDF to current accepted laboratory evidence. */
export async function recordQc5(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'qc.accept');need(user,'result.review');
 if(!await operationalWorkflow(db))throw new LabError('OWNER_DECISIONS_HOLD',423);
 const d=z.strictObject({versionId:uuid,expectedRowVersion:rowVersion,criteriaReference:reasonText,templateReviewed:z.literal(true),disclosureReviewed:z.literal(true),abnormalAcknowledged:z.boolean(),reason:reasonText,benchRevision:z.number().int().positive().optional(),benchMeasurementsReviewed:z.literal(true).optional()}).parse(input);
 const pre=await versionOf(db,d.versionId);if(!pre.round_id||!pre.attempt_id||pre.kind!=='RESULT')throw new LabError('QC5_LINKED_RESULT_REQUIRED',409);
 await lockChain(db,pre.round_id,pre.attempt_id,[pre.id]);let v=await versionOf(db,pre.id,true);
 if(v.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 if(!['Linked','ValidationBlocked','PendingCertification'].includes(v.state))throw new LabError('QC5_LINKED_RESULT_REQUIRED',409);
 if(v.parsed.abnormal&&!d.abnormalAcknowledged)throw new LabError('ABNORMAL_ACK_REQUIRED',422);
 if(isNoCallReport(v.parsed)){
  const event=(await db.query<{id:string|null}>('SELECT task1_no_call_source($1) id',[v.attempt_id])).rows[0]?.id;
  if(!event)throw new LabError('NO_CALL_CURRENT_FAILED_ATTEMPT_AND_REVIEW_REQUIRED',409);
  const reviewed=(await db.query<{id:string}>('SELECT id FROM result_review WHERE version_id=$1 ORDER BY created_at DESC LIMIT 1',[v.id])).rows[0];if(!reviewed)throw new LabError('REVIEW_NOT_RECORDED',409);
  const sourceHash=createHash('sha256').update(event+':'+v.sha256).digest('hex');
  const q=(await db.query<{id:string}>(`INSERT INTO result_qc5_review(version_id,attempt_id,report_sha256,source_sha256,review_id,criteria_reference,reason,reviewer_id,no_call_event_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[v.id,v.attempt_id,v.sha256,sourceHash,reviewed.id,d.criteriaReference,d.reason,user.id,event])).rows[0];
  const g=(await gateFor(db,v,'VALIDATION'))!;if(!g.eligible)throw new LabError('QC5_GATE_FAILED',409,{failed:g.failed,pending:g.pending});
  v=await validate(db,user,v);
  await audit(db,user,'RESULT_QC5_ACCEPTED','result_qc5_review',q.id,{outcome:'NO_CALL',ruleVersion:'OWNER_TASK1_EXTERNAL_NO_CALL_20261024'});
  return {id:q.id,outcome:v.state};
 }
 // ส่ง OUT LAB (Owner 2026-12-23): the outside lab's PDF is the analysis evidence; bind the review to the outside-lab attempt (migration 246).
 if(await resultLinkKind(db,v.attempt_id)==='OUTSIDE_LAB'){
  const reviewed=(await db.query<{id:string}>('SELECT id FROM result_review WHERE version_id=$1 ORDER BY created_at DESC LIMIT 1',[v.id])).rows[0];
  if(!reviewed)throw new LabError('REVIEW_NOT_RECORDED',409);
  const sourceHash=digest({report:v.sha256,attemptId:v.attempt_id,outLab:true,reviewId:reviewed.id});
  const q=(await db.query<{id:string}>(`INSERT INTO result_qc5_review(version_id,attempt_id,report_sha256,source_sha256,review_id,criteria_reference,reason,reviewer_id,out_lab)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,true) RETURNING id`,[v.id,v.attempt_id,v.sha256,sourceHash,reviewed.id,d.criteriaReference,d.reason,user.id])).rows[0];
  const gate=(await gateFor(db,v,'VALIDATION'))!;
  if(!gate.eligible)throw new LabError('QC5_GATE_FAILED',409,{failed:gate.failed,pending:gate.pending});
  v=await validate(db,user,v);
  await audit(db,user,'RESULT_QC5_ACCEPTED','result_qc5_review',q.id,{outcome:'OUT_LAB',ruleVersion:'OUT-LAB-20261223'});
  return {id:q.id,outcome:v.state};
 }
 const halos=await halosReportEvidence(db,v.id);
 if(halos){
  const reviewed=(await db.query<{id:string}>('SELECT id FROM result_review WHERE version_id=$1 ORDER BY created_at DESC LIMIT 1',[v.id])).rows[0];
  if(!reviewed)throw new LabError('REVIEW_NOT_RECORDED',409);
  const sourceHash=digest({report:v.sha256,attemptId:v.attempt_id,halosRowId:halos.rowId,reviewId:reviewed.id});
  const q=(await db.query<{id:string}>(`INSERT INTO result_qc5_review(version_id,attempt_id,report_sha256,source_sha256,review_id,criteria_reference,reason,reviewer_id,halos_row_id)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[v.id,v.attempt_id,v.sha256,sourceHash,reviewed.id,d.criteriaReference,d.reason,user.id,halos.rowId])).rows[0];
  const a=(await db.query<{state:string}>('SELECT state FROM analytical_attempt WHERE id=$1',[v.attempt_id])).rows[0];
  if(a.state==='Assigned'){
   await db.query("UPDATE analytical_attempt SET state='InProgress' WHERE id=$1",[v.attempt_id]);
   // Only when not yet set (finalizeSheet sets it): the Worker may not update a Re-Sampling round (>=2) at all, even with no change (WORKER_ROUND2_PROHIBITED).
   await db.query('UPDATE specimen_round SET analysis_started=true WHERE id=$1 AND NOT analysis_started',[v.round_id]);a.state='InProgress';
  }
  if(a.state==='InProgress')await db.query("UPDATE analytical_attempt SET state='AnalysisComplete' WHERE id=$1",[v.attempt_id]);
  if(['InProgress','AnalysisComplete'].includes(a.state))await db.query("UPDATE analytical_attempt SET state='FinalQcAccepted' WHERE id=$1",[v.attempt_id]);
  const gate=(await gateFor(db,v,'VALIDATION'))!;
  if(!gate.eligible)throw new LabError('QC5_GATE_FAILED',409,{failed:gate.failed,pending:gate.pending});
  v=await validate(db,user,v);
  await audit(db,user,'RESULT_QC5_ACCEPTED','result_qc5_review',q.id,{outcome:'HALOS_CONFIRMED',ruleVersion:'HALOS-REPORT-EVIDENCE-20261111'});
  return {id:q.id,outcome:v.state};
 }
 let upstream=await attemptEvidence(db,v.attempt_id!,user.id);
 const hasInSystemSequencing=!!upstream.sequencingId;
 const sequencingReviewerMismatch=()=>!hasInSystemSequencing&&!!upstream.benchReviewId&&upstream.benchReviewerId!==user.id;
 if(sequencingReviewerMismatch()&&d.benchMeasurementsReviewed!==true)throw new LabError('SEQUENCING_REVIEWER_MISMATCH',409);
 // A current P4 sequencing attempt is accepted from its verified HALOS handoff and QC4 review below.
 // Do not ask the result reviewer to create a second Owner worksheet review after sequencing.
 if(!hasInSystemSequencing&&(!upstream.current||!upstream.analysisAccepted||!upstream.benchReviewId||sequencingReviewerMismatch())){
  await reviewBenchForResult(db,user,v.attempt_id!,{revision:d.benchRevision,measurementsReviewed:d.benchMeasurementsReviewed,reason:d.reason});
  upstream=await attemptEvidence(db,v.attempt_id!,user.id);
 }
 if(sequencingReviewerMismatch())throw new LabError('SEQUENCING_REVIEWER_MISMATCH',409);
 if(!upstream.current||!upstream.analysisAccepted||!upstream.benchReviewId&&(!upstream.poolId||!upstream.dnbId||!upstream.sequencingId))throw new LabError('QC5_ACCEPTED_UPSTREAM_REQUIRED',409);
 const reviewed=(await db.query('SELECT id FROM result_review WHERE version_id=$1 ORDER BY created_at DESC LIMIT 1',[v.id])).rows[0];if(!reviewed)throw new LabError('REVIEW_NOT_RECORDED',409);
 const sourceHash=digest({report:v.sha256,attemptId:v.attempt_id,poolId:upstream.poolId,dnbId:upstream.dnbId,sequencingId:upstream.sequencingId,benchReviewId:upstream.benchReviewId??null,reviewId:reviewed.id});
 const qc5=(await db.query<{id:string}>(`INSERT INTO result_qc5_review(version_id,attempt_id,pool_id,dnb_id,sequencing_id,report_sha256,source_sha256,review_id,criteria_reference,reason,reviewer_id,bench_review_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,[v.id,v.attempt_id,upstream.poolId,upstream.dnbId,upstream.sequencingId,v.sha256,sourceHash,reviewed.id,d.criteriaReference,d.reason,user.id,upstream.benchReviewId??null])).rows[0];
 const a=(await db.query<{state:string}>('SELECT state FROM analytical_attempt WHERE id=$1',[v.attempt_id])).rows[0];
 if(a.state==='Assigned'&&upstream.benchReviewId){await db.query("UPDATE analytical_attempt SET state='InProgress' WHERE id=$1",[v.attempt_id]);a.state='InProgress';await db.query('UPDATE specimen_round SET analysis_started=true WHERE id=$1 AND NOT analysis_started',[v.round_id]);}
 if(a.state==='InProgress')await db.query("UPDATE analytical_attempt SET state='AnalysisComplete' WHERE id=$1",[v.attempt_id]);
 if(['InProgress','AnalysisComplete'].includes(a.state))await db.query("UPDATE analytical_attempt SET state='FinalQcAccepted' WHERE id=$1",[v.attempt_id]);
 const gate=(await gateFor(db,v,'VALIDATION'))!;
 if(!gate.eligible)throw new LabError('QC5_GATE_FAILED',409,{failed:gate.failed,pending:gate.pending});
 v=await validate(db,user,v);
 await audit(db,user,'RESULT_QC5_ACCEPTED','result_qc5_review',qc5.id,{outcome:'Accepted',ruleVersion:'AUTHORIZED_QC5_REVIEW_v1'});
 return {id:qc5.id,outcome:v.state};
}

/** "รับรองและส่งผล" (§11.5): one transaction, lock order, RG/RN re-evaluated now. Eligible or not, nothing is released:
 *  AL-5, OD-05 and OD-07 are open, `result.certify`/`notice.release` are denied and p5_release_authorized() is false. */
export async function certifyAttempt(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 const d=z.strictObject({versionId:uuid,idempotencyKey:z.string().regex(/^[A-Za-z0-9_-]{16,80}$/),abnormalAcknowledged:z.boolean(),expectedRowVersion:rowVersion,confirmed:z.boolean().optional()}).parse(input);
 need(user,'result.release.check');
 const operational=await operationalWorkflow(db);if(operational){need(user,'result.certify');if(d.confirmed!==true)throw new LabError('CERTIFICATION_CONFIRMATION_REQUIRED',422);}
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,75432850))',[d.idempotencyKey]);
 const prior=(await db.query<{version_id:string;gate:'RG'|'RN';predicates:GatePredicate[]}>('SELECT version_id,gate,predicates FROM result_gate_evaluation WHERE idempotency_key=$1',[d.idempotencyKey])).rows[0];
 if(prior){if(prior.version_id!==d.versionId)throw new LabError('IDEMPOTENCY_KEY_REUSED',409);const g=decideGate(prior.predicates,prior.gate);const release=operational?(await db.query<{id:string;suppressed:boolean}>('SELECT id,task3_his_presence_attested(version_id) suppressed FROM result_release WHERE version_id=$1',[prior.version_id])).rows[0]:null;return {outcome:release?'CertifiedReleased':g.eligible?'RELEASE_HOLD':'BLOCKED',releaseId:release?.id,outboundSuppressed:release?.suppressed??false,replayed:true,predicates:g.predicates,failed:g.failed,pending:g.pending,waitsForP4b:g.waitsForP4b};}
 const pre=await versionOf(db,d.versionId);if(!pre.round_id)throw new LabError('VALIDATION_REQUIRES_LINKED',409);
 await lockChain(db,pre.round_id,pre.attempt_id,[pre.id]);let v=await versionOf(db,pre.id,true);
 if(v.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 if(v.parsed.abnormal&&!d.abnormalAcknowledged)throw new LabError('ABNORMAL_ACK_REQUIRED',422);
 const g=(await gateFor(db,v,'CERTIFY_ATTEMPT',user.id))!;
 const outcome=g.eligible?(operational?'CERTIFIED_RELEASED':'RELEASE_HOLD'):'BLOCKED';
 await recordGate(db,v,g,'CERTIFY_ATTEMPT',outcome,user.id,d.idempotencyKey);
 if(!g.eligible&&v.state==='PendingCertification')v=await move(db,v,'ValidationBlocked',user.id,g.failed[0]??g.pending[0]??null);
 let releaseId:string|undefined;let outboundSuppressed=false;
 if(outcome==='CERTIFIED_RELEASED'){
  if(v.kind!=='RESULT'||!v.attempt_id)throw new LabError('RESULT_RELEASE_REQUIRED',409);
  v=await move(db,v,'CertifiedReleased',user.id,'AUTHORIZED_SESSION_CERTIFICATION');
  const release=(await db.query<{id:string}>("INSERT INTO result_release(version_id,case_id,round_id,kind,channel,certified_by,synthetic) VALUES($1,$2,$3,$4,'NIPT_ANC_VIEW',$5,false) RETURNING id",[v.id,v.case_id,v.round_id,v.kind,user.id])).rows[0];releaseId=release.id;
  await db.query("INSERT INTO result_release_completed(release_id,version_id,actor_id) VALUES($1,$2,$3)",[release.id,v.id,user.id]);
  // ส่ง OUT LAB (Owner 2026-12-23): the sample becomes "ออกผลแล้ว" at ส่ง HIS, the same moment as every other result (migration 246 checks the release).
  const att=(await db.query<{state:string;case_id:string}>("SELECT state,case_id FROM analytical_attempt WHERE id=$1",[v.attempt_id])).rows[0];
  if(att?.state==='SentOutLab')await setAttemptState(db,user,{id:v.attempt_id!,case_id:att.case_id,state:att.state},'Final',{reason:'OUT_LAB_RESULT_RELEASED',releaseId:release.id});
  // Task 3: an authorised "มีผลใน HIS แล้ว" attestation means HIS already holds this result: the release stays visible in NIPT/ANC
  // but no outbound delivery is queued (the P6 insert guard refuses one as well). Withdrawing the attestation queues it later.
  const suppression=(await db.query<{attested:boolean;eqa:boolean}>('SELECT task3_his_presence_attested($1) attested,nipt_case_is_eqa($2) eqa',[v.id,v.case_id])).rows[0];
  outboundSuppressed=suppression.attested||suppression.eqa;
  if(outboundSuppressed)await audit(db,user,'RESULT_OUTBOUND_SUPPRESSED','RESULT_RELEASE',release.id,{reasonCode:suppression.eqa?'EQA_NO_HIS':'HIS_PRESENCE_ATTESTED'});
  else await db.query("INSERT INTO job_outbox(kind,payload,idempotency_key) VALUES('result_release_completed',$1,$2)",[JSON.stringify({releaseId:release.id}),'release:'+release.id]);
 }
 await audit(db,user,'RESULT_CERTIFY_ATTEMPT','RESULT_VERSION',v.id,{outcome});
 return {outcome:outcome==='CERTIFIED_RELEASED'?'CertifiedReleased':outcome,releaseId,outboundSuppressed,replayed:false,predicates:g.predicates,failed:g.failed,pending:g.pending,waitsForP4b:g.waitsForP4b};
}
/**
 * P5-B (Owner 2026-10-18): the final report was produced and certified by the external analysis system, so NIPT-CBH asks one authorised
 * person for one confirmation: "ตรวจรับ PDF และยืนยันส่งผล". It records the review, QC5 (reports only) and the certification in one
 * transaction through the existing services, so every identity, version, consent, QC and RG gate still applies; any failure rolls back.
 */
export const EXTERNAL_FINAL_CRITERIA='EXTERNAL_FINAL_REPORT_CERTIFIED (Owner P5-B 2026-10-18)';
/** A version already reviewed + QC5'd (current) in PendingCertification is certified directly; review and QC5 are never recorded twice. */
async function alreadyReviewed(db:Queryable,versionId:string,path:'EXTERNAL'|'INTERNAL'){
 const v=await versionOf(db,versionId);
 // Origin/currency guards of each attestation path run before the short-circuit, so a false attestation is still refused.
 if(path==='EXTERNAL'&&v.origin==='INTERNAL_GENERATED')throw new LabError('EXTERNAL_ATTESTATION_NOT_FOR_INTERNAL_REPORT',409);
 if(path==='INTERNAL'){
  if(v.origin!=='INTERNAL_GENERATED')throw new LabError('INTERNAL_RELEASE_REQUIRES_INTERNAL_REPORT',409);
  if(!(await db.query<{ok:boolean}>('SELECT task3_internal_version_current($1) ok',[v.id])).rows[0].ok)throw new LabError('INTERNAL_REPORT_AUTHORITY_REQUIRED',409);
 }
 return v.state==='PendingCertification'&&await releaseReviewed(db,versionId);
}
export async function acceptAndRelease(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 const d=z.strictObject({versionId:uuid,expectedRowVersion:rowVersion,idempotencyKey:z.string().regex(/^[A-Za-z0-9_-]{16,80}$/),externalFinalCertified:z.literal(true),identityAndValuesMatchPdf:z.literal(true),disclosureReviewed:z.literal(true),abnormalAcknowledged:z.boolean(),note:reviewNote.optional(),benchRevision:z.number().int().positive().optional(),benchMeasurementsReviewed:z.literal(true).optional()}).parse(input);
 if(!await operationalWorkflow(db))throw new LabError('OPERATIONAL_MODE_REQUIRED',409);
 need(user,'result.review');need(user,'result.certify');
 // A replayed key returns the recorded outcome without re-recording anything.
 if((await db.query('SELECT 1 FROM result_gate_evaluation WHERE idempotency_key=$1',[d.idempotencyKey])).rows[0]||await alreadyReviewed(db,d.versionId,'EXTERNAL'))return certifyAttempt(db,user,{versionId:d.versionId,idempotencyKey:d.idempotencyKey,abnormalAcknowledged:d.abnormalAcknowledged,expectedRowVersion:d.expectedRowVersion,confirmed:true});
 const v=await reviewExternalForRelease(db,user,{versionId:d.versionId,expectedRowVersion:d.expectedRowVersion,abnormalAcknowledged:d.abnormalAcknowledged,...(d.note?{note:d.note}:{}),...(d.benchRevision?{benchRevision:d.benchRevision}:{}),...(d.benchMeasurementsReviewed?{benchMeasurementsReviewed:true}:{})});
 return certifyAttempt(db,user,{versionId:v.id,idempotencyKey:d.idempotencyKey,abnormalAcknowledged:d.abnormalAcknowledged,expectedRowVersion:v.row_version,confirmed:true});
}
/** Result-release simplification (Task 3): review + QC5 (or the migration review) only. The version stops at PendingCertification
 *  ("waiting to send to HIS"); certification and release belong to the later Send HIS step. */
/** Free-text note on a review/acceptance: no 13-digit (national ID like) numbers. */
const reviewNote=z.string().trim().max(500).refine(x=>!/\d{13}/.test(x),'REASON_TEXT_INVALID');
export async function reviewExternalForRelease(db:Queryable,user:Staff,input:unknown):Promise<VersionRow>{
 await assertSession(db,user);
 const d=z.strictObject({versionId:uuid,expectedRowVersion:rowVersion,abnormalAcknowledged:z.boolean(),note:reviewNote.optional(),benchRevision:z.number().int().positive().optional(),benchMeasurementsReviewed:z.literal(true).optional()}).parse(input);
 if(!await operationalWorkflow(db))throw new LabError('OPERATIONAL_MODE_REQUIRED',409);
 need(user,'result.review');
 const pre=await versionOf(db,d.versionId);
 // The external-final attestation is never a path for a report NIPT-CBH generated itself (Task 3 T3-08-04).
 if(pre.origin==='INTERNAL_GENERATED')throw new LabError('EXTERNAL_ATTESTATION_NOT_FOR_INTERNAL_REPORT',409);
 if(pre.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 await recordReview(db,user,{versionId:pre.id,valuesMatchPdf:true,abnormalAcknowledged:d.abnormalAcknowledged,...(d.note?{note:d.note}:{}),expectedRowVersion:pre.row_version});
 let v=await versionOf(db,pre.id);
 const migrated=await migrationResultEvidence(db,v.id);
 if(v.kind==='RESULT'&&migrated.migrated&&!isNoCallReport(v.parsed)){
  if(!migrated.current)throw new LabError('MIGRATION_CURRENT_ANALYTICAL_PROVENANCE_REQUIRED',409);
  await db.query(`INSERT INTO migration_result_review(version_id,record_id,analysis_id,source_sha256,report_sha256,record_row_version,case_id,round_id,attempt_id,reviewed_by,identity_confirmed,official_final_confirmed,disclosure_reviewed,note)
   SELECT v.id,m.id,a.id,s.sha256,v.sha256,m.row_version,v.case_id,v.round_id,v.attempt_id,$2,true,true,true,$3
   FROM result_report_version v JOIN migration_record m ON m.case_id=v.case_id AND m.round_id=v.round_id AND m.attempt_id=v.attempt_id JOIN migration_analysis a ON a.record_id=m.id AND a.attempt_id=m.attempt_id JOIN migration_source s ON s.id=a.source_id WHERE v.id=$1 AND a.is_current AND a.classification='ANALYSIS'`,[v.id,user.id,d.note??null]);
  v=await validate(db,user,await versionOf(db,v.id));
 }else if(v.kind==='RESULT'){
  need(user,'qc.accept');
  await recordQc5(db,user,{versionId:v.id,expectedRowVersion:v.row_version,criteriaReference:EXTERNAL_FINAL_CRITERIA,templateReviewed:true,disclosureReviewed:true,abnormalAcknowledged:d.abnormalAcknowledged,reason:'ตรวจรับ PDF Final จากระบบวิเคราะห์ภายนอก (รอส่ง HIS)',...(d.benchRevision?{benchRevision:d.benchRevision}:{}),...(d.benchMeasurementsReviewed?{benchMeasurementsReviewed:true}:{})});
  v=await versionOf(db,v.id);
 }
 return v;
}
/** Failed/pending predicates of the validation gate, for blocked-completion details. */
export async function validationGateIssues(db:Queryable,versionId:string){const v=await versionOf(db,versionId);const g=await gateFor(db,v,'VALIDATION');return {failed:g?.failed??[],pending:g?.pending??[]};}
/** True when the version's review and QC5 are current by the gate's own rules: review recorded after the latest approving link event with no
 *  open link proposal, QC5 bound to this exact report sha256 (or, for a migrated record, the current migration review). */
export async function releaseReviewed(db:Queryable,versionId:string):Promise<boolean>{
 const id=uuid.parse(versionId);
 const x=(await db.query<{reviewed:boolean;open_proposal:boolean;qc5:boolean}>(`SELECT ${REVIEW_CURRENT_SQL} reviewed,${OPEN_PROPOSAL_SQL} open_proposal,EXISTS(SELECT 1 FROM result_qc5_review q JOIN result_report_version v ON v.id=q.version_id WHERE q.version_id=$1 AND q.report_sha256=v.sha256 AND q.attempt_id IS NOT DISTINCT FROM v.attempt_id) qc5`,[id])).rows[0];
 if(!x.reviewed||x.open_proposal)return false;
 return x.qc5||(await migrationResultEvidence(db,id)).reviewed;
}
// ---------- Task 3 pathway A: reports generated by NIPT-CBH from HALOS data (INTERNAL_GENERATED) ----------
// The Final PDF enters the SAME ledger: intake (source INTERNAL_GENERATED) → parse of the actual PDF bytes → version → frozen-export
// link to the attempt resolved from the persisted export mapping → the same RG gates, review, QC5, certification and P6 release.
export const INTERNAL_FINAL_CRITERIA='INTERNAL_GENERATED_REPORT (Task 3 approved interpretation and DOCX master)';
const INTERNAL_LINK_REASON='ระบบเชื่อมโยงรายงานที่ออกในระบบกับ Attempt ตามไฟล์ส่งออก HALOS ที่บันทึกไว้';
export async function registerInternalVersion(db:Queryable,user:Staff,store:FileStore,internalReportId:string){
 const r=(await db.query<{id:string;pdf_sha256:string;attempt_id:string;round_id:string;case_id:string;halos_row_id:string;template_kind:string;version_id:string|null;export_id:string;export_kind:string;sample_key:string;import_id:string}>(
  'SELECT r.id,r.pdf_sha256,r.attempt_id,r.round_id,r.case_id,r.halos_row_id,r.template_kind,r.version_id,h.export_id,h.export_kind,h.sample_key,h.import_id FROM internal_report r JOIN halos_import_row h ON h.id=r.halos_row_id WHERE r.id=$1 FOR UPDATE OF r',[uuid.parse(internalReportId)])).rows[0];
 if(!r)throw new LabError('NOT_FOUND',404);if(r.version_id)return versionOf(db,r.version_id);
 const s=await resultSettings(db),bytes=await store.get(r.pdf_sha256);
 const intakeId=await registerIntake(db,store,{source:'INTERNAL_GENERATED',relativePath:null,originalName:`INTERNAL-${r.id}.pdf`,actorId:user.id,jobId:null},bytes);
 const state=await parseIntake(db,store,intakeId,{...limitsOf(s),acceptZip:false});
 if(state!=='Parsed')throw new LabError('INTERNAL_REPORT_READBACK_FAILED',409,{state});
 const i=(await db.query<{parsed:Parsed;parser_version:string}>('SELECT parsed,parser_version FROM result_intake_file WHERE id=$1',[intakeId])).rows[0],p=i.parsed;
 if(p.templateKind!==r.template_kind)throw new LabError('INTERNAL_REPORT_TEMPLATE_READBACK_MISMATCH',409);
 await lockChain(db,r.round_id,r.attempt_id,[]);
 let v=(await db.query<VersionRow>("INSERT INTO result_report_version(intake_file_id,sha256,kind,template_kind,template_version,parser_version,parsed,imported_by,origin) VALUES($1,$2,'RESULT',$3,$4,$5,$6,$7,'INTERNAL_GENERATED') RETURNING *",
  [intakeId,r.pdf_sha256,p.templateKind,p.templateVersion,i.parser_version,JSON.stringify(p),user.id])).rows[0];
 await event(db,v.id,null,'Imported',user.id,null,{source:'INTERNAL_GENERATED',internalReportId:r.id});
 v=await move(db,await move(db,v,'Parsed',user.id,null,{},{parserVersion:p.parserVersion}),'Unlinked',user.id,null);
 await db.query("UPDATE result_intake_file SET state='Imported',decided_at=now() WHERE id=$1",[intakeId]);
 await db.query('UPDATE internal_report SET version_id=$2 WHERE id=$1',[r.id,v.id]);
 await audit(db,user,'RESULT_INTERNAL_REGISTERED','RESULT_VERSION',v.id,{outcome:v.state,origin:'INTERNAL_GENERATED'});
 // The printed identity must read back as the attempt's own identity; otherwise the report is wrong and nothing is linked.
 const target=await targetOf(db,user,v,r.round_id,r.attempt_id),cross=crossCheck(p,target,await roundRequest(db,r.round_id),s.gaToleranceDays);
 const bad=crossFailures(cross,'RESULT');if(bad.length)throw new LabError('INTERNAL_REPORT_IDENTITY_READBACK_MISMATCH',409,{failed:bad,cross});
 if(await seriesExists(db,'RESULT',r.round_id,v.id))return v;
 await lockChain(db,r.round_id,r.attempt_id,[v.id]);v=await versionOf(db,v.id,true);
 const evidence={contract:'TASK3-FROZEN-EXPORT-v1',halosRowId:r.halos_row_id,halosImportId:r.import_id,exportId:r.export_id,exportKind:r.export_kind,sampleKey:r.sample_key,internalReportId:r.id,sha256:v.sha256,parserVersion:v.parser_version};
 await db.query("INSERT INTO result_link_event(version_id,event,mode,case_id,round_id,attempt_id,outcome,reason,cross_check,match_evidence,actor_id) VALUES($1,'FROZEN_EXPORT_LINKED','FROZEN_EXPORT',$2,$3,$4,'Linked',$5,$6,$7,$8)",
  [v.id,r.case_id,r.round_id,r.attempt_id,INTERNAL_LINK_REASON,JSON.stringify(cross),JSON.stringify(evidence),user.id]);
 v=await move(db,v,'Linked',user.id,'FROZEN_EXPORT_LINKED',{case_id:r.case_id,round_id:r.round_id,attempt_id:r.attempt_id,link_mode:'FROZEN_EXPORT'},{contract:evidence.contract});
 await audit(db,user,'RESULT_FROZEN_EXPORT_LINKED','RESULT_VERSION',v.id,{outcome:'Linked',reasonCode:'TASK3_FROZEN_EXPORT_V1'});
 return validate(db,user,v);
}
/**
 * "ออกผลใหม่แทนผลเดิม" (Owner 2026-11-12): the wrong released result is deleted (migration 226 result_purge_released) before the new
 * report is generated, so the round is empty and the new report links and waits to be sent as usual. Only the audit chain keeps its ids.
 */
export async function purgeReleasedForReplacement(db:Queryable,user:Staff,oldVersionId:string){
 const pre=await versionOf(db,oldVersionId);
 if(pre.state!=='CertifiedReleased'||!pre.round_id)throw new LabError('REPLACEMENT_REQUIRES_RELEASED_RESULT',409,{state:pre.state});
 await lockChain(db,pre.round_id,pre.attempt_id,[pre.id]);
 await db.query('SELECT result_purge_released($1)',[pre.id]);
 await audit(db,user,'RESULT_RELEASE_PURGED','RESULT_VERSION',pre.id,{outcome:'Deleted'});
}
/** "ตรวจรับรายงานและยืนยันส่งผล" for an internal report: same review, QC5 and certification transaction as P5-B, but with the internal
 *  attestation (content verified against the frozen interpretation), never the external-final attestation. */
export async function acceptInternalAndRelease(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);
 const d=z.strictObject({versionId:uuid,expectedRowVersion:rowVersion,idempotencyKey:z.string().regex(/^[A-Za-z0-9_-]{16,80}$/),reportContentVerified:z.literal(true),identityAndValuesMatchReport:z.literal(true),disclosureReviewed:z.literal(true),abnormalAcknowledged:z.boolean(),note:reviewNote.optional(),benchRevision:z.number().int().positive().optional(),benchMeasurementsReviewed:z.literal(true).optional()}).parse(input);
 if(!await operationalWorkflow(db))throw new LabError('OPERATIONAL_MODE_REQUIRED',409);
 need(user,'result.review');need(user,'result.certify');need(user,'qc.accept');
 if((await db.query('SELECT 1 FROM result_gate_evaluation WHERE idempotency_key=$1',[d.idempotencyKey])).rows[0]||await alreadyReviewed(db,d.versionId,'INTERNAL'))return certifyAttempt(db,user,{versionId:d.versionId,idempotencyKey:d.idempotencyKey,abnormalAcknowledged:d.abnormalAcknowledged,expectedRowVersion:d.expectedRowVersion,confirmed:true});
 const v=await reviewInternalForRelease(db,user,{versionId:d.versionId,expectedRowVersion:d.expectedRowVersion,abnormalAcknowledged:d.abnormalAcknowledged,...(d.note?{note:d.note}:{}),...(d.benchRevision?{benchRevision:d.benchRevision}:{}),...(d.benchMeasurementsReviewed?{benchMeasurementsReviewed:true}:{})});
 return certifyAttempt(db,user,{versionId:v.id,idempotencyKey:d.idempotencyKey,abnormalAcknowledged:d.abnormalAcknowledged,expectedRowVersion:v.row_version,confirmed:true});
}
/** Review + QC5 of an internal report; leaves the version in PendingCertification (Task 3 release simplification). */
export async function reviewInternalForRelease(db:Queryable,user:Staff,input:unknown):Promise<VersionRow>{
 await assertSession(db,user);
 const d=z.strictObject({versionId:uuid,expectedRowVersion:rowVersion,abnormalAcknowledged:z.boolean(),note:reviewNote.optional(),benchRevision:z.number().int().positive().optional(),benchMeasurementsReviewed:z.literal(true).optional()}).parse(input);
 if(!await operationalWorkflow(db))throw new LabError('OPERATIONAL_MODE_REQUIRED',409);
 need(user,'result.review');need(user,'qc.accept');
 const pre=await versionOf(db,d.versionId);
 if(pre.origin!=='INTERNAL_GENERATED')throw new LabError('INTERNAL_RELEASE_REQUIRES_INTERNAL_REPORT',409);
 if(pre.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 if(!(await db.query<{ok:boolean}>('SELECT task3_internal_version_current($1) ok',[pre.id])).rows[0].ok)throw new LabError('INTERNAL_REPORT_AUTHORITY_REQUIRED',409);
 await recordReview(db,user,{versionId:pre.id,valuesMatchPdf:true,abnormalAcknowledged:d.abnormalAcknowledged,...(d.note?{note:d.note}:{}),expectedRowVersion:pre.row_version});
 const v=await versionOf(db,pre.id);
 await recordQc5(db,user,{versionId:v.id,expectedRowVersion:v.row_version,criteriaReference:INTERNAL_FINAL_CRITERIA,templateReviewed:true,disclosureReviewed:true,abnormalAcknowledged:d.abnormalAcknowledged,reason:'ตรวจรับรายงานที่ออกในระบบตามชุดกฎที่อนุมัติ (รอส่ง HIS)',...(d.benchRevision?{benchRevision:d.benchRevision}:{}),...(d.benchMeasurementsReviewed?{benchMeasurementsReviewed:true}:{})});
 return versionOf(db,v.id);
}

// ---------- Task 3: "มีผลใน HIS แล้ว" — authorised user attestation that HIS already holds this exact result ----------
export const HIS_PRESENCE_STATEMENT='มีผลใน HIS แล้ว';
/** "มีผลใน HIS แล้ว" shows the PDF to ANC on the linked patient, so the PDF must not contradict that patient: HN, date of birth and lab number may be
 *  missing on one side but never different. */
async function identityMismatch(db:Queryable,v:VersionRow):Promise<boolean>{
 if(!v.round_id)return true;
 const t=(await db.query<{hn:string|null;printed_sample_id:string|null;ln_halos:string|null;ln:string}>('SELECT i.hn,(SELECT a.printed_sample_id FROM analytical_attempt a WHERE a.id=$2) printed_sample_id,n.ln_halos,l.ln FROM specimen_round_current r JOIN case_ln l ON l.id=r.case_ln_id LEFT JOIN p2_case_identity i ON i.case_id=r.case_id LEFT JOIN specimen_lab_number n ON n.round_id=r.id WHERE r.id=$1',[v.round_id,v.attempt_id])).rows[0];
 if(!t)return true;
 const c=crossCheck(v.parsed,t,await roundRequest(db,v.round_id),0);
 // Owner 2026-11-09: a different lab number alone does not block when HN and date of birth both agree.
 return c.hn==='MISMATCH'||c.dob==='MISMATCH'||(c.labNumber==='MISMATCH'&&!(c.hn==='MATCH'&&c.dob==='MATCH'));
}
export async function attestHisPresence(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'his.reconcile');
 const d=z.strictObject({versionId:uuid,confirmed:z.literal(true),sameConfirmed:z.boolean().optional(),note:z.string().trim().max(500).refine(x=>!/\d{13}/.test(x),'REASON_TEXT_INVALID').optional()}).parse(input);
 const pre=await versionOf(db,d.versionId);
 if(pre.kind!=='RESULT'||!pre.round_id||!['Linked','ValidationBlocked','PendingCertification','CertifiedReleased'].includes(pre.state))throw new LabError('HIS_ATTESTATION_LINKED_RESULT_REQUIRED',409);
 await lockChain(db,pre.round_id,pre.attempt_id,[pre.id]);const v=await versionOf(db,pre.id,true);
 if((await db.query('SELECT 1 FROM result_his_attestation WHERE version_id=$1 AND withdrawn_at IS NULL',[v.id])).rows[0])throw new LabError('HIS_ATTESTATION_EXISTS',409);
 if(!d.sameConfirmed&&await identityMismatch(db,v))throw new LabError('HIS_ATTESTATION_IDENTITY_MISMATCH',409);   // a person who says "this is the same patient" decides; only automatic and bulk paths are guarded
 const release=(await db.query<{id:string}>("SELECT id FROM result_release WHERE version_id=$1 AND state='Active'",[v.id])).rows[0];
 // Once a transfer exists the delivery has started; HIS state is then reconciled through P6, never by this checkbox.
 if(release&&(await db.query('SELECT 1 FROM p6_transfer WHERE clinical_release_id=$1',[release.id])).rows[0])throw new LabError('HIS_ATTESTATION_TRANSFER_EXISTS',409);
 if(release)await db.query("UPDATE job_outbox SET state='Cancelled',cancel_epoch=cancel_epoch+1 WHERE kind='result_release_completed' AND payload->>'releaseId'=$1 AND state<>'Cancelled'",[release.id]);
 const row=(await db.query<{id:string}>("INSERT INTO result_his_attestation(version_id,round_id,case_id,statement,his_state,note,effect,actor_id) VALUES($1,$2,$3,$4,'PRESENT_IN_HIS',$5,$6,$7) RETURNING id",
  [v.id,v.round_id,v.case_id,HIS_PRESENCE_STATEMENT,d.note??null,release?'SUPPRESSED_PENDING_DELIVERY':'SUPPRESSED_BEFORE_RELEASE',user.id])).rows[0];
 await audit(db,user,'RESULT_HIS_PRESENCE_ATTESTED','RESULT_VERSION',v.id,{outcome:release?'SUPPRESSED_PENDING_DELIVERY':'SUPPRESSED_BEFORE_RELEASE'});
 return {id:row.id,effect:release?'SUPPRESSED_PENDING_DELIVERY':'SUPPRESSED_BEFORE_RELEASE'};
}
export async function withdrawHisAttestation(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'his.reconcile');
 const d=z.strictObject({attestationId:uuid,reason:reasonText}).parse(input);
 const a=(await db.query<{id:string;version_id:string;withdrawn_at:Date|null}>('SELECT id,version_id,withdrawn_at FROM result_his_attestation WHERE id=$1',[d.attestationId])).rows[0];
 if(!a)throw new LabError('NOT_FOUND',404);if(a.withdrawn_at)throw new LabError('HIS_ATTESTATION_ALREADY_WITHDRAWN',409);
 const v=await versionOf(db,a.version_id);await lockChain(db,v.round_id!,v.attempt_id,[v.id]);
 await db.query('UPDATE result_his_attestation SET withdrawn_at=clock_timestamp(),withdrawn_by=$2,withdraw_reason=$3 WHERE id=$1',[a.id,user.id,d.reason]);
 // A released result that was never sent is now queued once (the P6 unique transfer per release keeps delivery exactly-once).
 const release=(await db.query<{id:string}>("SELECT r.id FROM result_release r WHERE r.version_id=$1 AND r.state='Active' AND NOT EXISTS(SELECT 1 FROM migration_record m WHERE m.case_id=r.case_id) AND NOT EXISTS(SELECT 1 FROM p6_transfer t WHERE t.clinical_release_id=r.id)",[v.id])).rows[0];
 if(release&&!(await db.query<{eqa:boolean}>('SELECT nipt_case_is_eqa($1) eqa',[v.case_id])).rows[0].eqa)await db.query("INSERT INTO job_outbox(kind,payload,idempotency_key) VALUES('result_release_completed',$1,$2) ON CONFLICT(idempotency_key) DO NOTHING",[JSON.stringify({releaseId:release.id}),`release:${release.id}:attestation-withdrawn:${a.id}`]);
 await audit(db,user,'RESULT_HIS_ATTESTATION_WITHDRAWN','RESULT_VERSION',v.id,{outcome:release?'DELIVERY_QUEUED':'WITHDRAWN'});
 return {id:a.id,deliveryQueued:!!release};
}
/** Outage provenance for an external ReadyGen PDF imported after NIPT-CBH was unavailable. Optional; never required to import. */
export async function recordExternalFallback(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'result.import');
 const d=z.strictObject({versionId:uuid,outageReference:z.string().trim().min(8).max(300).refine(x=>!/[\r\n\0]/.test(x)&&!/\d{13}/.test(x),'REFERENCE_INVALID'),outageStartedAt:z.iso.datetime({offset:true}).nullable().default(null),outageEndedAt:z.iso.datetime({offset:true}).nullable().default(null),packageSha256:z.string().regex(/^[a-f0-9]{64}$/).nullable().default(null),note:z.string().trim().max(500).nullable().default(null)}).parse(input);
 const v=await versionOf(db,d.versionId);if(v.origin!=='EXTERNAL_READYGEN')throw new LabError('FALLBACK_REQUIRES_EXTERNAL_VERSION',409);
 if((await db.query('SELECT 1 FROM result_external_fallback WHERE version_id=$1',[v.id])).rows[0])throw new LabError('FALLBACK_ALREADY_RECORDED',409);
 const row=(await db.query<{id:string}>("INSERT INTO result_external_fallback(version_id,external_system,outage_reference,outage_started_at,outage_ended_at,package_sha256,note,recorded_by) VALUES($1,'READYGEN',$2,$3,$4,$5,$6,$7) RETURNING id",
  [v.id,d.outageReference,d.outageStartedAt,d.outageEndedAt,d.packageSha256,d.note,user.id])).rows[0];
 await db.query('INSERT INTO result_version_event(version_id,from_state,to_state,actor_id,reason,details) VALUES($1,$2,$2,$3,$4,$5)',[v.id,v.state,user.id,'EXTERNAL_READYGEN_OUTAGE_FALLBACK',JSON.stringify({fallbackId:row.id,synthetic:!await operationalWorkflow(db)})]);
 await audit(db,user,'RESULT_EXTERNAL_FALLBACK_RECORDED','RESULT_VERSION',v.id,{outcome:'RECORDED',origin:'EXTERNAL_READYGEN'});
 return {id:row.id};
}

const VOIDABLE_STATES:string[]=['Unlinked','LinkConflict','Linked','ValidationBlocked','PendingCertification'];
/** Void. Before release it discards a stuck item (never linked, link conflict, linked, blocked or waiting to send); after release it needs a release, which AL-5 holds. Voided frees the open-version slot of the series. */
export async function voidVersion(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);const d=z.strictObject({versionId:uuid,reason:reasonText,expectedRowVersion:rowVersion}).parse(input);
 need(user,'result.revise');const v=await versionOf(db,d.versionId,true);if(v.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 if(v.state==='CertifiedReleased')throw new LabError('RELEASE_HOLD_AL5',423);
 if(!VOIDABLE_STATES.includes(v.state))throw new LabError('VOID_STATE_NOT_ALLOWED',409,{state:v.state});
 // HIS already holds this result by the user's own statement: discarding it here would leave HIS with a result NIPT-CBH no longer has. Withdraw the attestation first.
 if((await db.query<{attested:boolean}>('SELECT task3_his_presence_attested($1) attested',[v.id])).rows[0].attested)throw new LabError('HIS_ATTESTATION_ACTIVE',409);
 const after=await move(db,v,'Voided',user.id,d.reason);await audit(db,user,'RESULT_IMPORT_VOIDED','RESULT_VERSION',v.id,{outcome:after.state});return {outcome:after.state};
}

/**
 * "เลือกผู้ป่วย" from the Action-needed tab (Owner 2026-11-07): one person proposes and approves the link, then a ReadyGen PDF is reviewed so it waits to be sent.
 * Both link steps keep their own authority (result.link.manual propose + approve), their events and audit rows; nothing here releases or sends anything.
 * A PDF that already has QC5 for this exact file (relink after an earlier review) only needs a fresh review, exactly as sendToHis does.
 */
/** Owner 2026-11-09: choosing a patient on the results board needs no typed reason. The link history keeps who picked and when; this fixed text says how. */
export const PICK_DEFAULT_REASON='เลือกผู้ป่วยจากหน้าผลตรวจ NIPT';
export async function pickPatient(db:Queryable,user:Staff,input:unknown):Promise<{state:string;reviewSkipped?:string;shownToAnc?:true;attestFailed?:string}>{
 await assertSession(db,user);
 const d=z.strictObject({versionId:uuid,expectedRowVersion:rowVersion,caseId:uuid,roundId:uuid,attemptId:uuid.nullable(),reason:reasonText.default(PICK_DEFAULT_REASON),abnormalAcknowledged:z.boolean().default(false),hisPresent:z.literal(true).optional(),sameConfirmed:z.boolean().optional()}).parse(input);
 need(user,'result.link.manual','propose');need(user,'result.link.manual','approve');
 const pre=await versionOf(db,d.versionId);
 if(pre.state!=='Unlinked')throw new LabError('LINK_REQUIRES_UNLINKED',409);
 if(pre.row_version!==d.expectedRowVersion)throw new LabError('VERSION_CONFLICT',409);
 const target=(await db.query<{case_id:string}>('SELECT case_id FROM specimen_round WHERE id=$1',[d.roundId])).rows[0];
 if(!target||target.case_id!==d.caseId)throw new LabError('PICK_TARGET_MISMATCH',422);
 await proposeLink(db,user,{versionId:d.versionId,roundId:d.roundId,attemptId:d.attemptId,reason:d.reason,expectedRowVersion:d.expectedRowVersion});
 await decideLink(db,user,{versionId:d.versionId,decision:'APPROVE',reason:d.reason,expectedRowVersion:(await versionOf(db,d.versionId)).row_version,...(d.sameConfirmed?{sameConfirmed:true}:{})});
 let v=await versionOf(db,d.versionId),reviewSkipped:string|undefined;
 // The review is opportunistic (spec 5.4 "ยังไม่ตรวจรับ": review + QC5 can still be recorded when sending). It runs in its own savepoint so that
 // a refusal (operational mode, lab evidence, abnormal acknowledgement, bench reviewer ...) never undoes the link.
 if(v.origin==='EXTERNAL_READYGEN'&&v.kind==='RESULT'&&['Linked','ValidationBlocked'].includes(v.state)&&!await releaseReviewed(db,v.id)){
  await db.query('SAVEPOINT pick_review');
  try{
   const qc5=(await db.query<{attempt_id:string|null}>('SELECT attempt_id FROM result_qc5_review WHERE version_id=$1',[v.id])).rows[0];
   // A QC5 bound to another attempt (the PDF was unlinked and picked again) can never serve this link: nothing is written, the PDF is discarded and re-imported.
   if(qc5&&qc5.attempt_id!==v.attempt_id)throw new LabError('QC5_BOUND_TO_OTHER_ATTEMPT',409);
   if(qc5)await recordReview(db,user,{versionId:v.id,valuesMatchPdf:true,abnormalAcknowledged:d.abnormalAcknowledged,expectedRowVersion:v.row_version});
   else await reviewExternalForRelease(db,user,{versionId:v.id,expectedRowVersion:v.row_version,abnormalAcknowledged:d.abnormalAcknowledged});
   await db.query('RELEASE SAVEPOINT pick_review');
  }catch(e){
   await db.query('ROLLBACK TO SAVEPOINT pick_review');await db.query('RELEASE SAVEPOINT pick_review');
   if(!(e instanceof LabError))throw e;
   reviewSkipped=e.code;
  }
  v=await versionOf(db,v.id);
 }
 // "มีผลใน HIS แล้ว" in the same step: the link above stays even if the statement is refused (e.g. the PDF contradicts the patient), and the reason is returned.
 let shown=false,attestFailed:string|undefined;
 if(d.hisPresent){
  await db.query('SAVEPOINT pick_attest');
  try{await attestHisPresence(db,user,{versionId:v.id,confirmed:true,...(d.sameConfirmed?{sameConfirmed:true}:{})});await db.query('RELEASE SAVEPOINT pick_attest');shown=true;}
  catch(e){await db.query('ROLLBACK TO SAVEPOINT pick_attest');await db.query('RELEASE SAVEPOINT pick_attest');if(!(e instanceof LabError))throw e;attestFailed=e.code;}
  v=await versionOf(db,v.id);
 }
 return {state:v.state,...(reviewSkipped?{reviewSkipped}:{}),...(shown?{shownToAnc:true as const}:{}),...(attestFailed?{attestFailed}:{})};
}

// ---------- Reads ----------
export const OPEN_BUCKETS={unlinked:['Unlinked'],conflict:['LinkConflict'],blocked:['ValidationBlocked'],pending:['PendingCertification'],closed:['RejectedImport','Superseded','Voided','CertifiedReleased']} as const;
export async function resultQueue(db:Queryable,user:Staff,input:unknown={}){
 const {queryResults}=await import('./query');
 const result=await queryResults(db,user,input);
 const latest=(await db.query<{folder:string;at:Date}>("SELECT regexp_replace(relative_path,'/?[^/]+$','') folder,max(i.decided_at) at FROM result_intake_file i WHERE i.source='FOLDER' AND i.state='Imported' AND i.relative_path IS NOT NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 1")).rows[0]??null;
 return {...result,latestFolder:latest,releaseHold:true};
}
export async function versionDetail(db:Queryable,user:Staff,id:string){
 need(user,'result.review','read');const v=await versionOf(db,id);
 const intake=(await db.query<{source:string;relative_path:string|null;original_name:string;member_name:string|null;byte_size:string;container:string;actor_id:string;created_at:Date}>('SELECT source,relative_path,original_name,member_name,byte_size,container,actor_id,created_at FROM result_intake_file WHERE id=$1',[v.intake_file_id])).rows[0];
 const [events,links,gates,reviews]=await Promise.all([
  db.query("SELECT e.from_state,e.to_state,e.reason,e.created_at,u.display_name actor FROM result_version_event e LEFT JOIN app_user u ON u.id=e.actor_id WHERE e.version_id=$1 ORDER BY e.sequence",[v.id]),
  db.query("SELECT e.event,e.mode,e.match_evidence,e.round_id,e.attempt_id,e.outcome,e.reason,e.cross_check,e.revision,e.created_at,e.actor_id,u.display_name actor FROM result_link_event e JOIN app_user u ON u.id=e.actor_id WHERE e.version_id=$1 ORDER BY e.sequence",[v.id]),
  db.query("SELECT g.gate,g.purpose,g.outcome,g.eligible,g.predicates,g.created_at,u.display_name actor FROM result_gate_evaluation g LEFT JOIN app_user u ON u.id=g.actor_id WHERE g.version_id=$1 ORDER BY g.created_at DESC LIMIT 10",[v.id]),
  db.query("SELECT w.abnormal_acknowledged,w.note,w.created_at,u.display_name reviewer,w.reviewer_id FROM result_review w JOIN app_user u ON u.id=w.reviewer_id WHERE w.version_id=$1 ORDER BY w.created_at",[v.id])]);
 const s=await resultSettings(db);
 const proposal=await openProposal(db,v.id);
 const target=v.round_id?(await db.query<{round_number:number;ln:string;ln_halos:string|null;printed_sample_id:string|null;attempt_number:number|null;attempt_state:string|null;current:boolean}>('SELECT r.round_number,l.ln,n.ln_halos,a.printed_sample_id,a.attempt_number,a.state attempt_state,c.current_round_id=r.id current FROM specimen_round_current r JOIN nipt_case c ON c.id=r.case_id JOIN case_ln l ON l.id=r.case_ln_id LEFT JOIN specimen_lab_number n ON n.round_id=r.id LEFT JOIN analytical_attempt a ON a.id=$2 WHERE r.id=$1',[v.round_id,v.attempt_id])).rows[0]:null;
 const conflicts=await versionNameConflicts(db,v);
 const candidates=v.state==='Unlinked'&&v.kind!=='UNKNOWN'?await linkCandidates(db,user,v.parsed,s):[];
 const auto=v.state==='Unlinked'&&!proposal&&candidates[0]?autoMatchCandidate(candidates,{kind:v.kind,openRevision:!!await openInSeries(db,v,candidates[0].round.id)}):null;
 const operational=await operationalWorkflow(db);
 // Task 3: origin and its evidence are shown to LAB only (ANC sees one consistent result view for both origins).
 const internal=v.origin==='INTERNAL_GENERATED'?(await db.query(`SELECT r.id,r.state,r.template_kind "templateKind",r.template_code "templateCode",r.template_sha256 "templateSha256",r.pregnancy_source "pregnancySource",r.pregnancy_override_reason "overrideReason",
   r.ruleset,r.interpretation->'holds' holds,r.interpretation->'values' "values",r.download_name "downloadName",r.reported_at "reportedAt",r.approved_at "approvedAt",r.created_at "createdAt",r.batch_id "batchId",r.halos_row_id "halosRowId",h.import_id "halosImportId",
   r.reported_authority->>'legalName' "reportedName",r.reported_authority->>'license' "reportedLicense",r.reported_authority->>'basis' "reportedBasis",r.approved_authority->>'legalName' "approvedName",r.approved_authority->>'license' "approvedLicense",r.approved_authority->>'basis' "approvedBasis",
   o.display_name operator,task3_internal_version_current($1) current FROM internal_report r JOIN halos_import_row h ON h.id=r.halos_row_id JOIN app_user o ON o.id=r.operator_id WHERE r.version_id=$1`,[v.id])).rows[0]??null:null;
 const fallback=(await db.query(`SELECT f.outage_reference "outageReference",f.outage_started_at "outageStartedAt",f.outage_ended_at "outageEndedAt",f.note,f.recorded_at "recordedAt",u.display_name "recordedBy" FROM result_external_fallback f JOIN app_user u ON u.id=f.recorded_by WHERE f.version_id=$1`,[v.id])).rows[0]??null;
 const attestations=(await db.query(`SELECT a.id,a.statement,a.effect,a.note,a.attested_at "attestedAt",u.display_name actor,a.withdrawn_at "withdrawnAt",w.display_name "withdrawnBy",a.withdraw_reason "withdrawReason" FROM result_his_attestation a JOIN app_user u ON u.id=a.actor_id LEFT JOIN app_user w ON w.id=a.withdrawn_by WHERE a.version_id=$1 ORDER BY a.attested_at DESC`,[v.id])).rows;
 const transfer=(await db.query<{state:string|null}>(`SELECT t.model->>'state' state FROM p6_transfer t JOIN result_release r ON r.id=t.clinical_release_id WHERE r.version_id=$1`,[v.id])).rows[0]??null;
 // Reported by the previous system (Owner 2026-11-02): never offered certification, acceptance or review of the gate, and shown as such.
 const historicalReported=(await db.query('SELECT 1 FROM historical_reported_result WHERE version_id=$1',[v.id])).rows.length>0;
 const hisDelivery=(await readHisDeliveryStatuses(db,[v.id])).get(v.id);
 const benchEvidence=v.attempt_id&&authorize(user,'worksheet.read',{},'read')?await benchAttemptEvidence(db,v.attempt_id):null;
 const halos=operational?await halosReportEvidence(db,v.id):null;
 const releaseEvidence=operational&&v.attempt_id&&!halos?await attemptEvidence(db,v.attempt_id,user.id):null;
 return {historicalReported,hisDelivery,migration:await migrationResultEvidence(db,v.id),operational,nameConflicts:conflicts,origin:v.origin,internal,fallback,attestations,hisTransferState:transfer?.state??null,version:{id:v.id,origin:v.origin,kind:v.kind,templateKind:v.template_kind,templateVersion:v.template_version,parserVersion:v.parser_version,state:v.state,rowVersion:v.row_version,sha256:v.sha256,importedAt:v.imported_at,caseId:v.case_id,roundId:v.round_id,attemptId:v.attempt_id,linkMode:v.link_mode,supersedesId:v.supersedes_id,revision:v.revision},
  parsed:v.parsed,summary:summary(v.parsed),intake:{...intake,size:Number(intake.byte_size)},target,proposal,
  benchEvidence:benchEvidence&&!halos?{...benchEvidence,requiresReview:benchEvidence.ownerPaperRoute&&!releaseEvidence?.sequencingId&&(!releaseEvidence?.benchReviewId||releaseEvidence.benchReviewerId!==user.id)}:null,
  candidates,autoMatch:auto?{caseId:auto.caseId,roundId:auto.round.id,attemptId:auto.attempt.id,reason:AUTO_MATCH_REASON,linksDirectly:true}:null,
  gate:v.round_id?await gateFor(db,v,'VALIDATION'):null,events:events.rows,links:links.rows,gates:gates.rows,reviews:reviews.rows,
  can:{propose:authorize(user,'result.link.manual',{},'propose')&&v.state==='Unlinked'&&!proposal,decide:!!proposal&&authorize(user,'result.link.manual',{actorId:proposal.actor_id},'approve'),
   unlink:authorize(user,'result.link.manual',{},'approve')&&['LinkConflict','Linked','ValidationBlocked','PendingCertification'].includes(v.state)&&!v.supersedes_id,
   review:authorize(user,'result.review')&&!historicalReported&&['Linked','ValidationBlocked','PendingCertification'].includes(v.state),certify:authorize(user,'result.release.check')&&!!v.round_id&&!historicalReported,
   void:authorize(user,'result.revise')&&VOIDABLE_STATES.includes(v.state),releaseAuthorized:false,
   acceptRelease:!historicalReported&&v.origin==='EXTERNAL_READYGEN'&&operational&&authorize(user,'result.review')&&authorize(user,'result.certify')&&((await migrationResultEvidence(db,v.id)).migrated||authorize(user,'qc.accept'))&&['Linked','ValidationBlocked','PendingCertification'].includes(v.state),
   acceptInternal:!historicalReported&&v.origin==='INTERNAL_GENERATED'&&operational&&authorize(user,'result.review')&&authorize(user,'qc.accept')&&authorize(user,'result.certify')&&['Linked','ValidationBlocked','PendingCertification'].includes(v.state),
   attestHis:authorize(user,'his.reconcile')&&v.kind==='RESULT'&&['Linked','ValidationBlocked','PendingCertification','CertifiedReleased'].includes(v.state)&&!transfer&&!attestations.some(a=>!(a as {withdrawnAt:unknown}).withdrawnAt),
   recordFallback:v.origin==='EXTERNAL_READYGEN'&&authorize(user,'result.import')&&!fallback}};
}
export async function readVersionFile(db:Queryable,user:Staff,store:FileStore,id:string){
 need(user,'result.review','read');const v=await versionOf(db,id);
 await db.query("INSERT INTO result_access_log(actor_id,case_id,version_id,purpose) VALUES($1,$2,$3,'LAB_REVIEW_FILE')",[user.id,v.case_id,v.id]);
 return {bytes:await store.get(v.sha256),sha256:v.sha256,pdf:(await db.query<{container:string}>('SELECT container FROM result_intake_file WHERE id=$1',[v.intake_file_id])).rows[0].container==='PDF'};
}
export async function readIntakeFile(db:Queryable,user:Staff,store:FileStore,id:string){
 need(user,'result.import');const r=(await db.query<{sha256:string;container:string|null;actor_id:string}>('SELECT sha256,container,actor_id FROM result_intake_file WHERE id=$1',[uuid.parse(id)])).rows[0];
 if(!r||r.actor_id!==user.id||r.container!=='PDF')throw new LabError('NOT_FOUND',404);
 return {bytes:await store.get(r.sha256),sha256:r.sha256};
}

/** ANC Result Viewer (§11.8, §11.10, LD-08): per round, only the current Released version; unreleased PDFs and notices never leave
 *  this function. Redraw badges come from the operational order (LD-03), not from any PDF. Every read is access-logged. */
export async function ancCaseResults(db:Queryable,user:Staff,caseId:string){
 await assertSession(db,user);
 const c=(await db.query<{id:string;current_round_id:string;registration_origin:string;unit_id:string|null}>('SELECT c.id,c.current_round_id,c.registration_origin,(SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=c.id ORDER BY s.unit_id LIMIT 1) unit_id FROM nipt_case c WHERE c.id=$1',[uuid.parse(caseId)])).rows[0];
 if(!c||!authorize(user,'result.read.released',{unitId:c.unit_id??undefined,origin:c.registration_origin as 'ANC'},'read'))throw new LabError('NOT_FOUND',404);
 const [rounds,redraws,releases]=await Promise.all([
  // Owner 2026-12-11: a Re-Sampling (R) round shows the newest collection date among its sources, as its report prints it; the
  // first collection's date carried on the R round is not the date. Every other round shows the round's own date.
  db.query<{id:string;round_number:number;state:string;collection_date:string|null}>(`SELECT r.id,r.round_number,r.state,
   (CASE WHEN EXISTS(SELECT 1 FROM specimen_lab_number n WHERE n.round_id=r.id AND n.original_round_id IS NOT NULL)
    THEN GREATEST(r.collection_date,(SELECT max(y.d) FROM (SELECT DISTINCT ON(f.source) f.collection_date d FROM p2_collection_fact f WHERE f.round_id=r.id ORDER BY f.source,f.sequence DESC) y))
    ELSE r.collection_date END)::text collection_date
   FROM specimen_round_current r WHERE r.case_id=$1 ORDER BY r.round_number DESC`,[c.id]),
  db.query<{source_round_id:string;reason_code:string;state:string;requested_at:Date}>("SELECT source_round_id,reason_code,state,requested_at FROM redraw_request WHERE case_id=$1 AND state IN ('Requested','Completed')",[c.id]),
  db.query<{id:string;version_id:string;round_id:string;kind:string;state:string;certified_at:Date;revised:boolean;parsed:Parsed}>("SELECT r.id,r.version_id,r.round_id,r.kind,r.state,r.certified_at,v.supersedes_id IS NOT NULL revised,v.parsed FROM result_release r JOIN result_report_version v ON v.id=r.version_id WHERE r.case_id=$1 AND r.state IN ('Active','Superseded','Voided') ORDER BY r.certified_at DESC",[c.id])]);
 await db.query("INSERT INTO result_access_log(actor_id,case_id,purpose) VALUES($1,$2,'ANC_RESULT_LIST')",[user.id,c.id]);
 // A result imported from Genomic-CBH and matched to its complete PDF was already issued by the previous system (Owner 2026-11-02). It has no
 // NIPT-CBH release, and never gets one here; ANC reads it as its own kind of result, with the exact PDF, and nothing about it is "certified" by us.
 const legacy=(await db.query<{id:string;round_id:string;parsed:Parsed}>('SELECT h.version_id id,h.round_id,v.parsed FROM historical_reported_result h JOIN result_report_version v ON v.id=h.version_id WHERE h.case_id=$1',[c.id])).rows;
 const delivery=await readHisDeliveryStatuses(db,releases.rows.map(r=>r.version_id));
 // หมายเหตุผลตรวจ (Owner 2026-12-11): the Lab's note on an issued result; ANC sees it in a popup before the result.
 const notes=await currentResultNotes(db,rounds.rows.map(r=>r.id));
 return {currentRoundId:c.current_round_id,releaseHold:!await operationalWorkflow(db),notePopup:seesNotePopup(user),
  canEditNote:authorize(user,'result.note.write',{unitId:c.unit_id??undefined,origin:c.registration_origin as 'ANC'}),rounds:rounds.rows.map(r=>{
  const d=redraws.rows.find(x=>x.source_round_id===r.id);const mine=releases.rows.filter(x=>x.round_id===r.id);
  return {id:r.id,number:r.round_number,state:r.state,current:r.id===c.current_round_id,collectionDate:r.collection_date,note:notes.get(r.id)??null,
   redraw:d?{reasonCode:d.reason_code,label:REDRAW_LABELS[d.reason_code as keyof typeof REDRAW_LABELS]??REDRAW_LABELS.OTHER,requestedAt:d.requested_at}:null,
   result:(()=>{const x=mine.find(y=>y.kind==='RESULT'&&y.state==='Active');if(x)return {id:x.id,kind:x.kind,state:x.state,certified_at:x.certified_at,revised:x.revised,summary:ancSummary(x.parsed),hisDelivery:delivery.get(x.version_id)};
    const h=legacy.find(y=>y.round_id===r.id);return h?{id:h.id,kind:'RESULT',state:'HistoricalReported',certified_at:null,revised:false,historical:true as const,summary:ancSummary(h.parsed)}:null;})(),
   notices:mine.filter(x=>x.kind==='REDRAW_NOTICE'&&x.state==='Active').map(({parsed:_p,...x})=>(void _p,x)),history:mine.filter(x=>x.state!=='Active').map(x=>({id:x.id,kind:x.kind,state:x.state}))};
 })};
}
export type ReleasedFileMode='VIEW'|'DOWNLOAD'|'PRINT';
const ACCESS_PURPOSE:Record<ReleasedFileMode,string>={VIEW:'ANC_RESULT_FILE',DOWNLOAD:'ANC_RESULT_DOWNLOAD',PRINT:'ANC_RESULT_PRINT_VIEW'};
/** The exact certified bytes of the current release (either origin). Download uses the configured name; print only opens the browser's
 *  print path for the same file — physical printing is never recorded as done. Every read is access-logged with its purpose. */
export async function readReleasedFile(db:Queryable,user:Staff,store:FileStore,releaseId:string,mode:ReleasedFileMode='VIEW'){
 await assertSession(db,user);
 const r=(await db.query<{case_id:string;version_id:string;sha256:string;unit_id:string|null;registration_origin:string;ln:string;ln_halos:string|null;hn:string|null;parsed:Parsed;template_kind:string;certified_at:Date;series:number;internal_name:string|null;internal_patient:string|null;internal_code:string|null}>(
  `SELECT r.case_id,r.version_id,v.sha256,(SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=r.case_id ORDER BY s.unit_id LIMIT 1) unit_id,c.registration_origin,l.ln,n.ln_halos,i.hn,v.parsed,v.template_kind,r.certified_at,
    (SELECT count(*)::int FROM result_release x WHERE x.round_id=r.round_id AND x.kind=r.kind AND x.certified_at<=r.certified_at) series,ir.download_name internal_name,ir.bindings#>>'{values,patientName}' internal_patient,ir.template_code internal_code
   FROM result_release r JOIN result_report_version v ON v.id=r.version_id JOIN nipt_case c ON c.id=r.case_id JOIN specimen_round s2 ON s2.id=r.round_id JOIN case_ln l ON l.id=s2.case_ln_id
   LEFT JOIN specimen_lab_number n ON n.round_id=r.round_id LEFT JOIN p2_case_identity i ON i.case_id=r.case_id LEFT JOIN internal_report ir ON ir.version_id=v.id WHERE r.id=$1 AND r.state='Active'`,[uuid.parse(releaseId)])).rows[0];
 if(!r||!authorize(user,'result.read.released',{unitId:r.unit_id??undefined,origin:r.registration_origin as 'ANC'},'read'))throw new LabError('NOT_FOUND',404);
 await db.query('INSERT INTO result_access_log(actor_id,case_id,version_id,purpose) VALUES($1,$2,$3,$4)',[user.id,r.case_id,r.version_id,ACCESS_PURPOSE[mode]]);
 const name=await reportDownloadName(db,r.version_id);
 return {bytes:await store.get(r.sha256),sha256:r.sha256,name};
}
/** The exact PDF of a result already reported by the previous system (Genomic-CBH). Same permission and unit scope as a released result, same access log
 *  purposes; it never exists for a version NIPT-CBH produced or released itself (the view excludes those), so it cannot expose an unreleased new result. */
export async function readHistoricalReportFile(db:Queryable,user:Staff,store:FileStore,versionId:string,mode:ReleasedFileMode='VIEW'){
 await assertSession(db,user);
 const r=(await db.query<{case_id:string;version_id:string;sha256:string;unit_id:string|null;registration_origin:string;ln:string;ln_halos:string|null;hn:string|null;parsed:Parsed;template_kind:string;imported_at:Date}>(
  `SELECT h.case_id,h.version_id,v.sha256,(SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=h.case_id ORDER BY s.unit_id LIMIT 1) unit_id,c.registration_origin,h.ln,h.ln_halos,i.hn,v.parsed,v.template_kind,v.imported_at
   FROM historical_reported_result h JOIN result_report_version v ON v.id=h.version_id JOIN nipt_case c ON c.id=h.case_id LEFT JOIN p2_case_identity i ON i.case_id=h.case_id WHERE h.version_id=$1`,[uuid.parse(versionId)])).rows[0];
 if(!r||!authorize(user,'result.read.released',{unitId:r.unit_id??undefined,origin:r.registration_origin as 'ANC'},'read'))throw new LabError('NOT_FOUND',404);
 await db.query('INSERT INTO result_access_log(actor_id,case_id,version_id,purpose) VALUES($1,$2,$3,$4)',[user.id,r.case_id,r.version_id,ACCESS_PURPOSE[mode]]);
 const name=await reportDownloadName(db,r.version_id,{historical:true});
 return {bytes:await store.get(r.sha256),sha256:r.sha256,name};
}
/** ANC summary of the certified report: exactly the values printed on it (either origin), never a raw analysis panel. */
export function ancSummary(p:Parsed){
 if(isNoCallReport(p))return {template:p.templateKind,noCall:true as const,qc:p.results.qc.value};
 return {template:p.templateKind,noCall:false as const,t21:p.results.t21.value,t18:p.results.t18.value,t13:p.results.t13.value,qc:p.results.qc.value,
  fetalSex:p.templateKind==='SINGLETON'?p.results.fetalSex.value:null,yChromosome:p.templateKind==='TWIN'?p.results.yChromosome.value:null,
  sca:p.templateKind==='SINGLETON'?{xo:p.results.xo.value,xxx:p.results.xxx.value,xxy:p.results.xxy.value,xyy:p.results.xyy.value}:null,fetalFraction:p.results.fetalFraction.value};
}

// ---------- Owner 2026-10-18: fallback channel — upload the final PDF from the patient's case page ----------
// Same intake, parser, quarantine, storage, versioning, linkage and release rules as the folder channel; no second result system.
// The file is parsed in the web request, so the upload works while the Worker or the folder scan is down. The person picks the case,
// round and attempt; the PDF's identity must MATCH that target on every required key (RG-04 contract), otherwise nothing is attached.
// Uploading never reviews, certifies, releases or sends: the version still goes through linkage and "ตรวจรับ PDF และยืนยันส่งผล".
export const MANUAL_UPLOAD_CHANNEL='MANUAL_UPLOAD';
const caseUploadTarget=z.strictObject({caseId:uuid,roundId:uuid,attemptId:uuid.nullable()});
type CaseUploadTarget=z.infer<typeof caseUploadTarget>;
async function caseTarget(db:Queryable,user:Staff,t:CaseUploadTarget,kind:'RESULT'|'REDRAW_NOTICE'){
 const round=(await db.query<{case_id:string}>('SELECT case_id FROM specimen_round_current WHERE id=$1',[t.roundId])).rows[0];
 if(!round||round.case_id!==t.caseId)throw new LabError('NOT_FOUND',404);
 return targetOf(db,user,{kind} as VersionRow,t.roundId,kind==='RESULT'?t.attemptId:null);
}
async function compareWithTarget(db:Queryable,user:Staff,parsed:Parsed,t:CaseUploadTarget){
 const kind=parsed.templateKind==='REDRAW_NOTICE'?'REDRAW_NOTICE' as const:'RESULT' as const;
 const target=await caseTarget(db,user,t,kind);
 const cross=crossCheck(parsed,target,await roundRequest(db,t.roundId),(await resultSettings(db)).gaToleranceDays);
 // ส่ง OUT LAB: a result for a sample sent to an outside lab is checked on HN alone, like the folder channel (resultLinkKind).
 const failed=crossFailures(cross,kind==='RESULT'?await resultLinkKind(db,t.attemptId):kind);
 return {kind,cross,failed,conflict:failed.some(k=>cross[k]==='MISMATCH')};
}
/** Step 1: store, screen and parse the original, then compare the PDF with the selected case/round/attempt. */
export async function caseUploadCheck(db:Queryable,user:Staff,store:FileStore,input:{target:unknown;name:string;bytes:Buffer}){
 await assertSession(db,user);need(user,'result.import');
 const t=caseUploadTarget.parse(input.target);await caseTarget(db,user,t,'RESULT');
 const s=await resultSettings(db),limits=limitsOf(s);
 if(!input.bytes.length)throw new LabError('EMPTY_FILE',422);if(input.bytes.length>limits.maxBytes)throw new LabError('FILE_TOO_LARGE',422);
 const intakeId=await registerIntake(db,store,{source:'UPLOAD',relativePath:null,originalName:input.name,actorId:user.id,jobId:null},input.bytes);
 const state=await parseIntake(db,store,intakeId,limits);
 const r=(await db.query<{state:string;reject_code:string|null;duplicate_of:string|null;container:string|null;parsed:Parsed|null;sha256:string;name:string}>('SELECT state,reject_code,duplicate_of,container,parsed,sha256,coalesce(member_name,original_name) name FROM result_intake_file WHERE id=$1',[intakeId])).rows[0];
 const base={intakeId,sha256:r.sha256,channel:MANUAL_UPLOAD_CHANNEL};
 if(state==='Duplicate'){
  // The same bytes already exist (from the folder or an earlier upload): never a second report, never a replacement.
  await audit(db,user,'RESULT_CASE_UPLOAD_DUPLICATE','RESULT_VERSION',r.duplicate_of!,{outcome:'Duplicate',reasonCode:MANUAL_UPLOAD_CHANNEL});
  return {...base,outcome:'DUPLICATE' as const,versionId:r.duplicate_of};
 }
 if(state==='Rejected')return {...base,outcome:'REJECTED' as const,code:r.reject_code};
 const refuse=async(code:string,extra:Record<string,unknown>={})=>{
  await db.query("UPDATE result_intake_file SET state='Expired',decided_at=now() WHERE id=$1 AND state='Parsed'",[intakeId]);
  await audit(db,user,'RESULT_CASE_UPLOAD_REFUSED','RESULT_INTAKE',intakeId,{outcome:'Refused',reasonCode:code});
  return {...base,outcome:'REFUSED' as const,code,...extra};
 };
 if(r.container==='ZIP_BATCH'||!r.parsed)return refuse('ONE_REPORT_PER_UPLOAD');
 if(r.parsed.templateKind==='UNKNOWN')return refuse('TEMPLATE_UNKNOWN');
 const c=await compareWithTarget(db,user,r.parsed,t);
 if(c.failed.length)return refuse(c.conflict?'IDENTITY_CONFLICT_WITH_SELECTED_CASE':'IDENTITY_NOT_VERIFIABLE',{cross:c.cross,failed:c.failed});
 const conflicts=await nameConflicts(db,r.name,r.sha256,null,intakeId);
 await audit(db,user,'RESULT_CASE_UPLOAD_CHECKED','RESULT_INTAKE',intakeId,{outcome:'READY',reasonCode:MANUAL_UPLOAD_CHANNEL});
 return {...base,outcome:'READY' as const,kind:c.kind,cross:c.cross,summary:summary(r.parsed),nameConflict:hasConflict(conflicts)};
}
/** Step 2: the person confirms; the same import then links through P5-A or a two-person proposal to the selected target. */
export async function caseUploadConfirm(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'result.import');
 const d=z.strictObject({target:caseUploadTarget,intakeId:uuid,acknowledgeNameConflict:z.boolean().optional()}).parse(input);
 const i=(await db.query<{state:string;actor_id:string;parsed:Parsed|null;job_id:string|null;source:string}>('SELECT state,actor_id,parsed,job_id,source FROM result_intake_file WHERE id=$1 FOR UPDATE',[d.intakeId])).rows[0];
 if(!i||i.actor_id!==user.id||i.source!=='UPLOAD'||i.job_id!==null)throw new LabError('NOT_FOUND',404);
 if(i.state!=='Parsed'||!i.parsed)throw new LabError('UPLOAD_NOT_READY',409);
 const c=await compareWithTarget(db,user,i.parsed,d.target);
 if(c.failed.length)throw new LabError(c.conflict?'IDENTITY_CONFLICT_WITH_SELECTED_CASE':'IDENTITY_NOT_VERIFIABLE',409,{failed:c.failed});
 const [out]=await confirmImport(db,user,{intakeIds:[d.intakeId],...(d.acknowledgeNameConflict?{acknowledgeNameConflicts:[d.intakeId]}:{})});
 if(!out.versionId)throw new LabError('UPLOAD_NOT_READY',409);
 if(out.outcome==='Duplicate')return {versionId:out.versionId,outcome:'DUPLICATE',state:(await versionOf(db,out.versionId)).state,next:'ไฟล์นี้มีในระบบแล้ว — ใช้รายการเดิม'};
 let v=await versionOf(db,out.versionId);
 await db.query('INSERT INTO result_version_event(version_id,from_state,to_state,actor_id,reason,details) VALUES($1,$2,$2,$3,$4,$5)',[v.id,v.state,user.id,'MANUAL_UPLOAD_FOR_CASE',JSON.stringify({channel:MANUAL_UPLOAD_CHANNEL,caseId:d.target.caseId,roundId:d.target.roundId,attemptId:d.target.attemptId,synthetic:!await operationalWorkflow(db)})]);
 await audit(db,user,'RESULT_CASE_UPLOADED','RESULT_VERSION',v.id,{outcome:v.state,reasonCode:MANUAL_UPLOAD_CHANNEL});
 // A system link can only be the same clean target; anything else is refused and rolls the whole upload back.
 if(v.round_id&&(v.round_id!==d.target.roundId||(c.kind==='RESULT'&&v.attempt_id!==d.target.attemptId)))throw new LabError('AUTO_LINK_TARGET_DIFFERS',409);
 let next='รอตรวจรับ PDF และยืนยันส่งผล';
 if(v.state==='Unlinked'){
  // The uploader proposes the selected target; a second authorised person approves (existing D-18 rule).
  await db.query('SAVEPOINT case_upload_link');
  try{
   await proposeLink(db,user,{versionId:v.id,roundId:d.target.roundId,attemptId:c.kind==='RESULT'?d.target.attemptId:null,reason:'อัปโหลด PDF จากรายการตรวจของผู้ป่วย ตัวตนตรงกับรายการที่เลือก',expectedRowVersion:v.row_version});
   await db.query('RELEASE SAVEPOINT case_upload_link');next='รอผู้รับรองคนที่สองยืนยันการเชื่อมโยง';
  }catch(e){await db.query('ROLLBACK TO SAVEPOINT case_upload_link');await db.query('RELEASE SAVEPOINT case_upload_link');if(!(e instanceof LabError))throw e;next=`ต้องจับคู่ในหน้าผลตรวจ (${e.code})`;}
  v=await versionOf(db,v.id);
 }
 return {versionId:v.id,outcome:'IMPORTED',state:v.state,linkMode:v.link_mode,next};
}
export type CasePdfStatus='NO_RESULT'|'AWAITING_MATCH'|'AWAITING_ACCEPTANCE'|'CONFIRMED';
/** PDF status of every round of a case for the Lab case page, plus the folder/Worker channel health. */
export async function caseResultStatus(db:Queryable,user:Staff,caseId:string){
 await assertSession(db,user);need(user,'result.review','read');
 const c=(await db.query<{id:string;current_round_id:string;registration_origin:string;unit_id:string|null;hn:string|null}>('SELECT c.id,c.current_round_id,c.registration_origin,(SELECT s.unit_id FROM case_unit_scope s WHERE s.case_id=c.id ORDER BY s.unit_id LIMIT 1) unit_id,i.hn FROM nipt_case c LEFT JOIN p2_case_identity i ON i.case_id=c.id WHERE c.id=$1',[uuid.parse(caseId)])).rows[0];
 if(!c||!caseVisible(user,c))throw new LabError('NOT_FOUND',404);
 const rounds=(await db.query<{id:string;round_number:number;received_at:Date|null}>('SELECT id,round_number,received_at FROM specimen_round_current WHERE case_id=$1 ORDER BY round_number',[c.id])).rows;
 const attempts=(await db.query<{id:string;round_id:string;attempt_number:number;state:string;printed_sample_id:string|null}>('SELECT id,round_id,attempt_number,state,printed_sample_id FROM analytical_attempt WHERE case_id=$1 ORDER BY attempt_number DESC',[c.id])).rows;
 const versions=(await db.query<{id:string;round_id:string|null;state:string;kind:string;imported_at:Date;link_mode:string|null;manual:boolean;open_proposal:boolean}>(
  `SELECT v.id,v.round_id,v.state,v.kind,v.imported_at,v.link_mode,
    EXISTS(SELECT 1 FROM result_version_event e WHERE e.version_id=v.id AND e.details->>'channel'='MANUAL_UPLOAD') manual,
    EXISTS(SELECT 1 FROM result_link_event e WHERE e.version_id=v.id AND e.event='PROPOSED' AND NOT EXISTS(SELECT 1 FROM result_link_event x WHERE x.version_id=v.id AND x.event IN ('APPROVED','REJECTED','UNLINKED','AUTO_LINKED') AND x.sequence>e.sequence)) open_proposal
   FROM result_report_version v
   WHERE v.case_id=$1 OR (v.state='Unlinked' AND $2::text IS NOT NULL AND ltrim(v.parsed->'identifiers'->'hn'->>'value','0')=ltrim($2::text,'0'))
      OR EXISTS(SELECT 1 FROM result_link_event e WHERE e.version_id=v.id AND e.case_id=$1 AND e.event='PROPOSED')
   ORDER BY v.imported_at DESC LIMIT 50`,[c.id,c.hn])).rows;
 const statusOf=(roundId:string):CasePdfStatus=>{
  const own=versions.filter(v=>v.round_id===roundId),loose=roundId===c.current_round_id?versions.filter(v=>!v.round_id):[];
  if(own.some(v=>v.state==='CertifiedReleased'))return 'CONFIRMED';
  if(own.some(v=>['Linked','ValidationBlocked','PendingCertification'].includes(v.state)))return 'AWAITING_ACCEPTANCE';
  if([...own,...loose].some(v=>v.state==='LinkConflict'||v.state==='Unlinked'||v.open_proposal))return 'AWAITING_MATCH';
  return 'NO_RESULT';
 };
 const s=SETTINGS.notifications.schema.parse((await readActiveSettings(db)).notifications??SETTINGS.notifications.default);
 const beat=(await db.query<{at:Date|null}>('SELECT max(observed_at) at FROM worker_heartbeat')).rows[0].at;
 const scan=(await db.query<{created_at:Date;result:Record<string,unknown>|null}>("SELECT j.created_at,r.result FROM job_outbox j LEFT JOIN integration_job_receipt r ON r.outbox_id=j.id WHERE j.kind='synthetic_result_scan' ORDER BY j.created_at DESC LIMIT 1")).rows[0]??null;
 const workerAlive=!!beat&&Date.now()-new Date(beat).getTime()<=s.staleSeconds*1000;
 return {caseId:c.id,currentRoundId:c.current_round_id,
  rounds:rounds.map(r=>({id:r.id,number:r.round_number,received:!!r.received_at,status:statusOf(r.id),attempts:attempts.filter(a=>a.round_id===r.id).map(a=>({id:a.id,number:a.attempt_number,state:a.state,printedSampleId:a.printed_sample_id}))})),
  versions:versions.map(v=>({id:v.id,roundId:v.round_id,state:v.state,kind:v.kind,importedAt:v.imported_at,linkMode:v.link_mode,channel:v.manual?MANUAL_UPLOAD_CHANNEL:'FOLDER_OR_RESULTS_PAGE',openProposal:v.open_proposal})),
  folderChannel:{workerAlive,lastHeartbeatAt:beat,lastScanAt:scan?.created_at??null,lastScanError:scan?(scan.result?((scan.result.errorCode as string|null)??null):'PENDING'):null,manualUploadAvailable:true},
  can:{upload:authorize(user,'result.import')}};
}
