"use client";
import {useEffect,useState} from "react";
import Link from "next/link";
import {useRouter} from "next/navigation";
import type {AnnualRevision,Signer,Snapshot} from "../../../packages/stock/evaluation";
import {CRITERION_LABELS,ISSUE_STATUS_LABELS,ISSUE_TYPE_LABELS} from "../../../packages/stock/vendor-vocab";
import {displayBe,displayBeDateTime} from "../../../packages/domain/thai-date";
import {stockApi,errorText} from "./stock-api";
import {PrintButton} from "./print-button";
import "../shared/console.css";
import "./stock.css";

// Port of Stock-BM annual-evaluation-editor.tsx and the annual report (BM: lib/vendors/annual-pdf.ts). In NIPT the final report is
// a print page (save as PDF from the browser), like the stock summary. Narrative fields are optional (BM 202610140001).
type Revision=AnnualRevision&{signatures:{evaluator:string|null;reviewer:string|null;approver:string|null}};
type FrozenCriterion={criterionCode:string;label:string;displayOrder:number;numerator:number;denominator:number;applicable:boolean;percentage:number|null;weight:number;effectiveWeight:number|null;weightedScore:number|null};
type Frozen={evidence:Snapshot;criteria:FrozenCriterion[];score:number;result:"pass"|"fail";policy:{version:string;passThreshold:number;minimumCoveragePercent:number;approvedAt:string;approvedByName:string};
 judgment:{summary:string;strengths:string;risksConcerns:string;recommendations:string};reportNumber:string;revision:number;finalizedAt:string};
const pct=(v:number|null|undefined)=>v==null?"—":`${Number(v).toFixed(2)}%`;
const TEXT:[keyof Pick<Revision,"summary"|"strengths"|"risksConcerns"|"recommendations">,string][]=[["summary","สรุปผลการประเมิน"],["strengths","จุดแข็ง"],["risksConcerns","ความเสี่ยง / ข้อกังวล"],["recommendations","ข้อเสนอแนะ"]];
const ROLES:[("evaluator"|"reviewer"|"approver"),string][]=[["evaluator","ผู้ประเมิน"],["reviewer","ผู้ทบทวน"],["approver","ผู้อนุมัติ"]];

export function EvaluationEditor({initial,canWrite}:{initial:Revision;canWrite:boolean}){
 const router=useRouter();
 const [rev,setRev]=useState(initial),[signers,setSigners]=useState<Signer[]>([]),[busy,setBusy]=useState(false),[notice,setNotice]=useState<{tone:"success"|"danger";text:string}|null>(null),[confirm,setConfirm]=useState(false);
 const [form,setForm]=useState({summary:rev.summary??"",strengths:rev.strengths??"",risksConcerns:rev.risksConcerns??"",recommendations:rev.recommendations??"",evaluatorId:rev.evaluatorId??"",reviewerId:rev.reviewerId??"",approverId:rev.approverId??""});
 useEffect(()=>{if(!canWrite||initial.status!=="draft")return;let live=true;stockApi<Signer[]>("/api/stock/signers").then(s=>{if(live)setSigners(s);},()=>undefined);return()=>{live=false;};},[canWrite,initial.status]);
 const reload=async()=>setRev(await stockApi<Revision>(`/api/stock/evaluations/${rev.id}`));
 const body=()=>({...form,evaluatorId:form.evaluatorId||null,reviewerId:form.reviewerId||null,approverId:form.approverId||null});
 async function run(kind:"save"|"refresh"|"finalize"){
  setBusy(true);setNotice(null);
  try{
   if(kind==="save"){await stockApi(`/api/stock/evaluations/${rev.id}`,"PATCH",body());setNotice({tone:"success",text:"บันทึกฉบับร่างแล้ว"});}
   if(kind==="refresh"){await stockApi(`/api/stock/evaluations/${rev.id}`,"PATCH",body());await stockApi(`/api/stock/evaluations/${rev.id}/refresh`,"POST",{});setNotice({tone:"success",text:"รีเฟรชหลักฐานแล้ว · ตรวจตัวเลขอีกครั้งก่อนสิ้นสุดรายงาน"});}
   if(kind==="finalize"){const r=await stockApi<{reportNumber:string}>(`/api/stock/evaluations/${rev.id}/finalize`,"POST",body());setConfirm(false);setNotice({tone:"success",text:`สิ้นสุดรายงาน ${r.reportNumber} แล้ว`});}
   await reload();
  }catch(e){setNotice({tone:"danger",text:errorText(e,kind==="finalize"?"สิ้นสุดรายงานไม่สำเร็จ":"ทำรายการไม่สำเร็จ")});setConfirm(false);}finally{setBusy(false);}
 }
 async function newRevision(){try{const r=await stockApi<{revisionId:string}>(`/api/stock/vendors/${rev.vendorId}/evaluations`,"POST",{fiscalYear:rev.fiscalYear});router.push(`/stock/evaluations/${r.revisionId}`);}catch(e){setNotice({tone:"danger",text:errorText(e,"สร้างฉบับร่างไม่สำเร็จ")});}}
 if(rev.status==="final"&&rev.frozen)return <FinalReport rev={rev} frozen={rev.frozen as unknown as Frozen} canWrite={canWrite} onNewRevision={newRevision} notice={notice}/>;
 const e=rev.evidence;
 const missing=[...(rev.policyStatus!=="approved"?["นโยบายการประเมินยังไม่ได้อนุมัติ"]:[]),...(rev.evidenceStale?["ข้อมูลหลักฐานเปลี่ยนไปแล้ว — กดรีเฟรชหลักฐาน"]:[]),
  ...ROLES.filter(([k])=>!form[`${k}Id` as const]).map(([,l])=>`เลือก${l}`),
  ...ROLES.map(([k,l])=>{const s=signers.find(x=>x.id===form[`${k}Id` as const]);return s&&!s.hasSignature?`${l} (${s.name}) ยังไม่มีลายเซ็น`:"";}).filter(Boolean)];
 return <section className="stock-console">
  <header className="stock-console-head"><div><Link href={`/stock/vendors/${rev.vendorId}`} className="help">← {e.vendor.vendorCode} · {e.vendor.name}</Link>
   <h1>รายงานประเมินผู้ขาย ปีงบประมาณ {rev.fiscalYear}</h1><p className="page-meta">ฉบับร่าง #{rev.revisionNumber} · นโยบาย {rev.policyVersion}{rev.policyStatus==="proposed"?" (ข้อเสนอ ยังไม่อนุมัติ)":""} · ปรับปรุง {displayBeDateTime(rev.updatedAt)}</p></div>
   <Link className="button secondary" href="/stock/signature">ตำแหน่งและลายเซ็นของฉัน</Link></header>
  <div aria-live="polite">{notice&&<p className={notice.tone==="success"?"notice success":"notice"} role={notice.tone==="danger"?"alert":"status"}>{notice.text}</p>}</div>
  {rev.evidenceStale&&<p className="notice warning-notice">ข้อมูลหลักฐานเปลี่ยนไปแล้วหลังสร้างฉบับร่าง — กด “รีเฟรชหลักฐาน” ก่อนสิ้นสุดรายงาน</p>}
  <section className="stock-panel"><h3>หลักฐาน</h3>
   <p className="help">ช่วงข้อมูล {displayBe(e.coverage.startDate)} – {displayBe(e.coverage.endDate)} · ตรวจรับแล้ว {e.coverage.completed} · ค้างประเมิน {e.coverage.pending} · ความครอบคลุม {pct(e.coverage.percentage)}</p>
   <div className="table-scroll"><table className="data-table"><thead><tr><th>เกณฑ์</th><th className="num">หลักฐาน (ตัวตั้ง/ตัวหาร)</th><th className="num">ผล</th></tr></thead>
    <tbody>{e.criteria.map(c=><tr key={c.criterionCode}><td>{c.displayOrder}. {CRITERION_LABELS[c.criterionCode]}</td><td className="num">{c.applicable?`${c.numerator} / ${c.denominator}`:"N/A"}</td><td className="num">{c.applicable?pct(c.percentage):"N/A"}</td></tr>)}</tbody></table></div>
   {canWrite&&<div className="row"><button type="button" className="button secondary" disabled={busy} onClick={()=>void run("refresh")}>รีเฟรชหลักฐาน</button></div>}
  </section>
  <fieldset className="stock-panel" disabled={!canWrite||busy}><legend>ผลการประเมินและข้อเสนอแนะ (ไม่บังคับ)</legend>
   {TEXT.map(([k,l])=><div key={k} className="field"><label htmlFor={`stock-ev-${k}`}>{l}</label><textarea id={`stock-ev-${k}`} rows={2} maxLength={4000} value={form[k]} onChange={x=>setForm({...form,[k]:x.target.value})}/></div>)}
  </fieldset>
  <fieldset className="stock-panel" disabled={!canWrite||busy}><legend>ผู้ลงนาม</legend>
   <p className="help">ผู้ลงนามต้องระบุตำแหน่งที่หน้า “ตำแหน่งและลายเซ็นของฉัน” และมีลายเซ็นก่อนสิ้นสุดรายงาน</p>
   <div className="form-grid">{ROLES.map(([k,l])=><div key={k} className="field"><label htmlFor={`stock-ev-${k}`}>{l}</label>
    <select id={`stock-ev-${k}`} value={form[`${k}Id` as const]} onChange={x=>setForm({...form,[`${k}Id`]:x.target.value})}><option value="">เลือกผู้ลงนาม</option>
     {signers.filter(s=>s.position).map(s=><option key={s.id} value={s.id}>{s.name} · {s.position}{s.hasSignature?"":" (ยังไม่มีลายเซ็น)"}</option>)}
     {form[`${k}Id` as const]&&!signers.some(s=>s.id===form[`${k}Id` as const])&&<option value={form[`${k}Id` as const]}>{rev[`${k}Name` as const]??"—"}</option>}</select></div>)}</div>
  </fieldset>
  {canWrite&&<div className="row stock-actionbar">
   <div>{missing.length>0&&<ul className="help" aria-label="สิ่งที่ยังต้องทำก่อนสิ้นสุดรายงาน">{missing.map(m=><li key={m}>{m}</li>)}</ul>}</div>
   <div className="row"><button type="button" className="button secondary" disabled={busy} onClick={()=>void run("save")}>บันทึกฉบับร่าง</button>
    <button type="button" className="button" disabled={busy} onClick={()=>setConfirm(true)}>สิ้นสุดรายงาน…</button></div></div>}
  {confirm&&<div className="stock-modal" role="dialog" aria-modal="true" aria-label="ยืนยันสิ้นสุดรายงาน"><div className="stock-modal-card">
   <h3>ยืนยันสิ้นสุดรายงานประเมินผู้ขาย</h3><p>เมื่อสิ้นสุดแล้ว ระบบจะคำนวณคะแนนตามนโยบายที่อนุมัติ ออกเลขรายงาน VE-{rev.fiscalYear}-xxxx และคัดลอกลายเซ็นของผู้ลงนามทั้ง 3 ท่าน รายงานจะแก้ไขไม่ได้ การแก้ไขต้องสร้างฉบับใหม่</p>
   <div className="row stock-modal-actions"><button type="button" className="button secondary" onClick={()=>setConfirm(false)}>ยกเลิก</button><button type="button" className="button" disabled={busy} onClick={()=>void run("finalize")}>{busy?"กำลังสิ้นสุดรายงาน…":"ยืนยันสิ้นสุดรายงาน"}</button></div>
  </div></div>}
 </section>;
}

function FinalReport({rev,frozen,canWrite,onNewRevision,notice}:{rev:Revision;frozen:Frozen;canWrite:boolean;onNewRevision:()=>void;notice:{tone:"success"|"danger";text:string}|null}){
 const e=frozen.evidence,v=e.vendor;
 return <main className="stock-report-page">
  <div className="stock-report-toolbar print-hidden"><Link className="button secondary" href={`/stock/vendors/${rev.vendorId}`}>← {v.vendorCode} · {v.name}</Link>
   <div className="row">{canWrite&&rev.isCurrent&&<button type="button" className="button secondary" onClick={onNewRevision}>สร้างฉบับร่างใหม่ (แก้ไขรายงาน)</button>}<PrintButton/></div></div>
  {notice&&<p className={(notice.tone==="success"?"notice success":"notice")+" print-hidden"}>{notice.text}</p>}
  {rev.supersededBy&&<p className="notice warning-notice print-hidden">รายงานนี้ถูกแทนที่ด้วย {rev.supersededBy}</p>}
  <section className="stock-report-sheet">
   <header className="stock-report-heading"><div><p className="stock-report-kicker">NIPT · Vendor Evaluation</p><h1>รายงานประเมินผู้ขายประจำปีงบประมาณ {rev.fiscalYear}</h1><p>{v.vendorCode} · {v.name}{v.legalName?` (${v.legalName})`:""}</p></div>
    <dl className="stock-report-meta"><div><dt>เลขที่รายงาน</dt><dd>{frozen.reportNumber}</dd></div><div><dt>ฉบับที่</dt><dd>{frozen.revision}</dd></div><div><dt>สิ้นสุดเมื่อ</dt><dd>{displayBeDateTime(frozen.finalizedAt)}</dd></div>
     <div><dt>นโยบาย</dt><dd>{frozen.policy.version}</dd></div><div><dt>เลขผู้เสียภาษี</dt><dd>{v.taxId??"-"}</dd></div></dl></header>
   <dl className="stock-report-summary">
    <div className={frozen.result==="pass"?"":"danger"}><dt>คะแนนถ่วงน้ำหนัก</dt><dd>{pct(frozen.score)}</dd><small>เกณฑ์ผ่าน {pct(frozen.policy.passThreshold)}</small></div>
    <div className={frozen.result==="pass"?"":"danger"}><dt>ผล</dt><dd>{frozen.result==="pass"?"ผ่าน":"ไม่ผ่าน"}</dd><small>{frozen.result==="pass"?"Pass":"Fail"}</small></div>
    <div><dt>ความครอบคลุมผลตรวจรับ</dt><dd>{pct(e.coverage.percentage)}</dd><small>ขั้นต่ำ {pct(frozen.policy.minimumCoveragePercent)}</small></div>
    <div><dt>การรับของ</dt><dd>{e.activity.receipts}</dd><small>Invoice {e.activity.invoices}</small></div>
    <div><dt>ปัญหา</dt><dd>{e.activity.openIssues+e.activity.resolvedIssues}</dd><small>แก้ไขแล้ว {e.activity.resolvedIssues}</small></div>
   </dl>
   <section className="stock-report-section"><div className="stock-report-section-heading"><div><p>Criteria</p><h2>ผลตามเกณฑ์</h2></div><span>ช่วงข้อมูล {displayBe(e.coverage.startDate)} – {displayBe(e.coverage.endDate)}</span></div>
    <table className="stock-report-table"><thead><tr><th>เกณฑ์</th><th>หลักฐาน</th><th>ผล</th><th>น้ำหนัก</th><th>น้ำหนักที่ใช้</th><th>คะแนนถ่วงน้ำหนัก</th></tr></thead>
     <tbody>{frozen.criteria.map(c=><tr key={c.criterionCode}><td><b>{c.displayOrder}. {c.label}</b></td><td className="quantity">{c.applicable?`${c.numerator} / ${c.denominator}`:"N/A"}</td><td className="quantity">{c.applicable?pct(c.percentage):"N/A"}</td>
      <td className="quantity">{c.weight}</td><td className="quantity">{c.effectiveWeight==null?"—":pct(c.effectiveWeight)}</td><td className="quantity">{c.weightedScore==null?"—":c.weightedScore.toFixed(2)}</td></tr>)}
      <tr><td colSpan={5}><b>รวม</b></td><td className="quantity"><b>{frozen.score.toFixed(2)}</b></td></tr></tbody></table></section>
   <section className="stock-report-section"><div className="stock-report-section-heading"><div><p>Judgment</p><h2>ผลการประเมินและข้อเสนอแนะ</h2></div></div>
    <table className="stock-report-table"><tbody>{TEXT.map(([k,l])=><tr key={k}><th>{l}</th><td>{frozen.judgment[k]||"-"}</td></tr>)}</tbody></table></section>
   {(e.issues as {id:string;issueType:string;status:string;description:string;openedAt:string}[]|undefined)?.length?<section className="stock-report-section"><div className="stock-report-section-heading"><div><p>Issues</p><h2>ปัญหาผู้ขายในปีงบประมาณ</h2></div></div>
    <table className="stock-report-table"><thead><tr><th>วันที่</th><th>ประเภท</th><th>สถานะ</th><th>รายละเอียด</th></tr></thead>
     <tbody>{(e.issues as {id:string;issueType:string;status:string;description:string;openedAt:string}[]).map(i=><tr key={i.id}><td>{displayBe(i.openedAt.slice(0,10))}</td><td>{ISSUE_TYPE_LABELS[i.issueType]??i.issueType}</td><td>{ISSUE_STATUS_LABELS[i.status]??i.status}</td><td>{i.description}</td></tr>)}</tbody></table></section>:null}
   <section className="stock-report-section stock-report-signers">{ROLES.map(([k,l])=><div key={k}>
    {/* eslint-disable-next-line @next/next/no-img-element -- a data URL copied into the frozen report; next/image inline styles are blocked by the CSP */}
    {rev.signatures[k]?<img src={rev.signatures[k]!} alt={`ลายเซ็น${l}`}/>:<span className="stock-report-muted">—</span>}
    <p>({rev[`${k}Name` as const]})</p><p>{rev[`${k}Position` as const]}</p><p className="help">{l}</p></div>)}</section>
   <footer className="stock-report-footer">นโยบาย {frozen.policy.version} อนุมัติโดย {frozen.policy.approvedByName} เมื่อ {displayBeDateTime(frozen.policy.approvedAt)} · รายงานที่สิ้นสุดแล้วแก้ไขไม่ได้ การแก้ไขเป็นฉบับใหม่ที่แทนที่ฉบับเดิม</footer>
  </section>
 </main>;
}
