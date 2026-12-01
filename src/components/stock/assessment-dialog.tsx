"use client";
import {useState} from "react";
import {ASSESSMENT_LABELS,ASSESSMENT_REASON_CODES,ASSESSMENT_REASON_LABELS,EMPTY_ASSESSMENT,assessmentIssues,hasAbnormalAnswer,normalizeAssessment,
 type AssessmentAnswers,type AssessmentReasonCode} from "../../../packages/stock/vendor-vocab";
import type {Assessment} from "../../../packages/stock/receiving";
import {stockApi,errorText} from "./stock-api";

/** Port of Stock-BM receipt-assessment-dialog.tsx: the post-receipt questionnaire (complete a pending one, or correct a completed one). */
export type AssessmentContext={receiptId:string;label:string;vendorLabel:string;receivedDate:string;quantities:{label:string;unit:string;received:number;expected:number|null}[];existing?:Assessment|null};
const fromExisting=(a:Assessment|null|undefined):AssessmentAnswers=>a&&a.status==='completed'?{productCondition:a.productCondition,documentation:a.documentation,itemCorrectness:a.itemCorrectness,
 coldChainApplicable:a.coldChainApplicable,coldChainCondition:a.coldChainCondition,hasComplaint:a.hasComplaint,note:a.note??'',reasonCodes:a.reasonCodes as AssessmentReasonCode[],otherReasonDetail:a.otherReasonDetail??''}:EMPTY_ASSESSMENT;

function Choice<T extends string|boolean>({name,value,options,onChange}:{name:string;value:T|null;options:[T,string][];onChange:(v:T)=>void}){
 return <div className="stock-chipset" role="radiogroup" aria-label={name}>{options.map(([v,label])=><label key={String(v)} className={"stock-chip-option"+(value===v?" is-selected":"")}>
  <input type="radio" name={name} checked={value===v} onChange={()=>onChange(v)}/><span>{label}</span></label>)}</div>;
}

export function AssessmentDialog({context,onClose,onSaved}:{context:AssessmentContext;onClose:()=>void;onSaved:(text:string)=>void}){
 const revising=context.existing?.status==='completed';
 const [a,setA]=useState<AssessmentAnswers>(fromExisting(context.existing)),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const set=<K extends keyof AssessmentAnswers>(k:K,v:AssessmentAnswers[K])=>setA(x=>({...x,[k]:v}));
 const abnormal=hasAbnormalAnswer(a);
 async function save(){
  const n=normalizeAssessment(a),issues=assessmentIssues(n);if(issues.length){setError(issues[0].message);return;}
  setBusy(true);setError("");
  const body={productCondition:n.productCondition,documentation:n.documentation,itemCorrectness:n.itemCorrectness,coldChainApplicable:n.coldChainApplicable,coldChainCondition:n.coldChainCondition,
   hasComplaint:n.hasComplaint,note:n.note||null,reasonCodes:n.reasonCodes,otherReasonDetail:n.otherReasonDetail||null};
  try{if(revising)await stockApi(`/api/stock/assessments/${context.existing!.id}`,"PATCH",body);else await stockApi(`/api/stock/receipts/${context.receiptId}/assessment`,"POST",body);
   onSaved(revising?"บันทึกการแก้ไขผลตรวจรับแล้ว":"บันทึกการประเมินการรับสินค้าแล้ว");}
  catch(e){setError(errorText(e,revising?"แก้ไขผลตรวจรับไม่สำเร็จ":"บันทึกการประเมินไม่สำเร็จ"));}finally{setBusy(false);}
 }
 const L=ASSESSMENT_LABELS;
 return <div className="stock-modal" role="dialog" aria-modal="true" aria-labelledby="stock-assessment-title">
  <div className="stock-modal-card stock-assessment">
   <h3 id="stock-assessment-title">{revising?"แก้ไขผลตรวจรับ":"ประเมินการรับสินค้า"}</h3>
   <p className="help">{context.label} · {context.vendorLabel} · {context.receivedDate}</p>
   {!revising&&<p className="notice success">รับเข้าสำเร็จและบันทึก stock แล้ว — การปิดหน้าต่างนี้ไม่ยกเลิกการรับ (การประเมินจะอยู่ในสถานะ Pending)</p>}
   <section><h4>จำนวนจากใบรับเข้า (ไม่ต้องกรอกซ้ำ)</h4>
    <ul className="stock-lot-balances">{context.quantities.map((q,i)=><li key={i}><span>{q.label}</span><span className="num">{q.received} {q.unit}{q.expected!=null?` / expected ${q.expected}`:""}</span></li>)}</ul>
    {context.quantities.every(q=>q.expected==null)&&<p className="help">ไม่ได้ผูกกับรายการคาดหมาย — บันทึกเฉพาะจำนวนที่ได้รับจริง</p>}</section>
   <div className="stock-question"><span className="label">{L.productCondition.title}</span><Choice name={L.productCondition.title} value={a.productCondition} options={[["normal",L.productCondition.options.normal],["abnormal",L.productCondition.options.abnormal]]} onChange={v=>set("productCondition",v)}/></div>
   <div className="stock-question"><span className="label">{L.documentation.title}</span><Choice name={L.documentation.title} value={a.documentation} options={[["complete",L.documentation.options.complete],["incomplete",L.documentation.options.incomplete]]} onChange={v=>set("documentation",v)}/></div>
   <div className="stock-question"><span className="label">{L.itemCorrectness.title}</span><Choice name={L.itemCorrectness.title} value={a.itemCorrectness} options={[["correct",L.itemCorrectness.options.correct],["problem",L.itemCorrectness.options.problem]]} onChange={v=>set("itemCorrectness",v)}/></div>
   <div className="stock-question"><span className="label">{L.coldChainApplicable.title}</span><Choice name={L.coldChainApplicable.title} value={a.coldChainApplicable} options={[[false,L.coldChainApplicable.options.false],[true,L.coldChainApplicable.options.true]]} onChange={v=>set("coldChainApplicable",v)}/></div>
   {a.coldChainApplicable&&<div className="stock-question"><span className="label">{L.coldChainCondition.title}</span><Choice name={L.coldChainCondition.title} value={a.coldChainCondition} options={[["appropriate",L.coldChainCondition.options.appropriate],["inappropriate",L.coldChainCondition.options.inappropriate]]} onChange={v=>set("coldChainCondition",v)}/></div>}
   <div className="stock-question"><span className="label">{L.hasComplaint.title}</span><Choice name={L.hasComplaint.title} value={a.hasComplaint} options={[[false,L.hasComplaint.options.false],[true,L.hasComplaint.options.true]]} onChange={v=>set("hasComplaint",v)}/></div>
   {abnormal&&<fieldset className="stock-multi"><legend>{L.reasonCodes.title} <span className="required-mark">(จำเป็น)</span></legend>
    <div className="stock-chips">{ASSESSMENT_REASON_CODES.map(c=><label key={c} className="stock-chip"><input type="checkbox" checked={a.reasonCodes.includes(c)} onChange={()=>set("reasonCodes",a.reasonCodes.includes(c)?a.reasonCodes.filter(x=>x!==c):[...a.reasonCodes,c])}/> {ASSESSMENT_REASON_LABELS[c]}</label>)}</div>
    {a.reasonCodes.includes("other")&&<div className="field"><label htmlFor="stock-as-other">รายละเอียดเหตุผลอื่น</label><input id="stock-as-other" maxLength={1000} value={a.otherReasonDetail} onChange={e=>set("otherReasonDetail",e.target.value)}/></div>}
   </fieldset>}
   <div className="field"><label htmlFor="stock-as-note">{L.note.title}{abnormal&&<span className="required-mark"> (จำเป็น)</span>}</label><textarea id="stock-as-note" rows={2} maxLength={2000} value={a.note} onChange={e=>set("note",e.target.value)}/></div>
   {error&&<p className="notice" role="alert">{error}</p>}
   <div className="row stock-modal-actions"><button type="button" className="button secondary" onClick={onClose}>{revising?"ยกเลิก":"ประเมินภายหลัง"}</button><button type="button" className="button" disabled={busy} onClick={()=>void save()}>{busy?"กำลังบันทึก…":revising?"บันทึกการแก้ไข":"บันทึกการประเมิน"}</button></div>
  </div>
 </div>;
}
