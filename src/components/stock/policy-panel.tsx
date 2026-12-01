"use client";
import {useState} from "react";
import Link from "next/link";
import type {EvaluationPolicy} from "../../../packages/stock/evaluation";
import {POLICY_STATUS_LABELS,policyProposalError,type PolicyProposalInput} from "../../../packages/stock/vendor-vocab";
import {displayBeDateTime} from "../../../packages/domain/thai-date";
import {stockApi,errorText} from "./stock-api";
import "../shared/console.css";
import "./stock.css";

// Port of Stock-BM vendor-policy-panel.tsx (labels kept): versioned policy, 8 weighted criteria, propose -> approve, frozen once approved.
// Owner 2026-12-01: LAB_STAFF approves (BM: Admin).
const toInput=(p:EvaluationPolicy):PolicyProposalInput=>({policyId:p.status==="proposed"?p.id:null,version:p.status==="proposed"?p.version:"",effectiveFromFiscalYear:p.effectiveFromFiscalYear,
 effectiveToFiscalYear:p.effectiveToFiscalYear,passThreshold:p.passThreshold??80,minimumCoveragePercent:p.minimumCoveragePercent??80,coverageStartDate:p.coverageStartDate,note:p.note??"",
 criteria:p.criteria.map(c=>({criterionCode:c.criterionCode,weight:c.weight??0}))});

export function PolicyPanel({initial,canWrite}:{initial:EvaluationPolicy[];canWrite:boolean}){
 const [policies,setPolicies]=useState(initial),[selected,setSelected]=useState(initial.find(p=>p.status==="proposed")?.id??initial[0]?.id??"");
 const [form,setForm]=useState<PolicyProposalInput|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState<{tone:"success"|"danger";text:string}|null>(null);
 const policy=policies.find(p=>p.id===selected);
 const reload=async()=>setPolicies(await stockApi<EvaluationPolicy[]>("/api/stock/policies"));
 async function save(approve:boolean){
  if(!form)return;const err=policyProposalError(form);if(err){setNotice({tone:"danger",text:err});return;}
  if(approve&&!window.confirm("หลังอนุมัติ เวอร์ชัน น้ำหนัก เกณฑ์ผ่าน และความครอบคลุมขั้นต่ำจะแก้ไขไม่ได้ และจะใช้คำนวณคะแนนรายงานประจำปีที่อ้างนโยบายนี้ · หากมีนโยบายอื่นที่อนุมัติแล้วและใช้ต่อเนื่องอยู่ ระบบจะให้นโยบายนั้นสิ้นสุดที่ปีก่อนปีเริ่มใช้ของเวอร์ชันนี้\n\nยืนยันบันทึกและอนุมัติ?"))return;
  setBusy(true);setNotice(null);
  try{const r=await stockApi<{policyId:string}>("/api/stock/policies","POST",form);
   if(approve)await stockApi(`/api/stock/policies/${r.policyId}/approve`,"POST",{});
   await reload();setSelected(r.policyId);setForm(null);setNotice({tone:"success",text:approve?"อนุมัตินโยบายแล้ว":"บันทึกข้อเสนอนโยบายแล้ว"});}
  catch(e){setNotice({tone:"danger",text:errorText(e,approve?"อนุมัตินโยบายไม่สำเร็จ":"บันทึกนโยบายไม่สำเร็จ")});await reload();}finally{setBusy(false);}
 }
 const total=form?form.criteria.reduce((s,c)=>s+(Number(c.weight)||0),0):0;
 return <section className="stock-console">
  <header className="stock-console-head"><div><Link href="/stock?view=vendors" className="help">← ผู้ขายทั้งหมด</Link><h1>นโยบายประเมินผู้ขาย</h1>
   <p className="page-meta">8 เกณฑ์ถ่วงน้ำหนัก · เกณฑ์ผ่านและความครอบคลุมขั้นต่ำ · ใช้ตามปีงบประมาณ (พ.ศ.)</p></div></header>
  <div aria-live="polite">{notice&&<p className={notice.tone==="success"?"notice success":"notice"} role={notice.tone==="danger"?"alert":"status"}>{notice.text}</p>}</div>
  <div className="tabs" role="tablist" aria-label="เวอร์ชัน">{policies.map(p=><button key={p.id} type="button" role="tab" className="tab" aria-selected={selected===p.id} onClick={()=>{setSelected(p.id);setForm(null);}}>{p.version} · {POLICY_STATUS_LABELS[p.status]}</button>)}</div>
  {policy&&!form&&<section className="stock-panel">
   {policy.status==="proposed"&&<p className="notice warning-notice">ข้อเสนอนี้ยังไม่ได้รับอนุมัติ จึงยังใช้คำนวณคะแนนหรือผลผ่านไม่ได้ ต้องตรวจตัวเลขและกดอนุมัติ — ค่าน้ำหนักและเกณฑ์ผ่านยังไม่ใช่นโยบายอย่างเป็นทางการ และยังใช้สร้างคะแนนไม่ได้</p>}
   {policy.status==="approved"&&<p className="notice success">อนุมัติโดย <strong>{policy.approvedByName??"—"}</strong> เมื่อ {displayBeDateTime(policy.approvedAt)}</p>}
   {policy.status==="retired"&&<p className="notice warning-notice">เลิกใช้แล้ว ไม่ใช้กับรายงานใหม่ · เดิมอนุมัติโดย {policy.approvedByName??"—"}</p>}
   <dl className="stock-info">{([["เวอร์ชัน",policy.version],["ปีงบประมาณที่ใช้ (พ.ศ.)",`${policy.effectiveFromFiscalYear}${policy.effectiveToFiscalYear?` – ${policy.effectiveToFiscalYear}`:" เป็นต้นไป"}`],
    ["เกณฑ์ผ่าน",policy.passThreshold==null?"ยังไม่กำหนด":`${policy.passThreshold}%`],["ความครอบคลุมขั้นต่ำ",policy.minimumCoveragePercent==null?"ยังไม่กำหนด":`${policy.minimumCoveragePercent}% ของรายการรับของที่ต้องประเมิน`],
    ["เริ่มช่วงข้อมูล",policy.coverageStartDate],["หมายเหตุ",policy.note??"—"]] as const).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
   <div className="table-scroll"><table className="data-table"><thead><tr><th>ลำดับ</th><th>เกณฑ์</th><th className="num">น้ำหนัก</th><th>หลักฐานที่ใช้</th><th>วิธีคำนวณ</th><th>กรณี N/A</th></tr></thead>
    <tbody>{policy.criteria.map(c=><tr key={c.criterionCode}><td>{c.displayOrder}</td><td>{c.label}</td><td className="num">{c.weight??"—"}</td><td className="help">{c.evidenceDefinition}</td><td className="help">{c.calculationDefinition}</td><td className="help">{c.naDefinition}</td></tr>)}</tbody></table></div>
   {canWrite&&<div className="row">{policy.status==="proposed"&&<button type="button" className="button" onClick={()=>setForm(toInput(policy))}>ตรวจและอนุมัติ / แก้ไขข้อเสนอ</button>}
    <button type="button" className="button secondary" onClick={()=>setForm({...toInput(policy),policyId:null,version:"",effectiveFromFiscalYear:policy.effectiveFromFiscalYear+1,effectiveToFiscalYear:null})}>สร้างข้อเสนอนโยบายเวอร์ชันใหม่</button></div>}
  </section>}
  {form&&<fieldset className="stock-panel" disabled={busy}><legend>{form.policyId?"ข้อเสนอ (รออนุมัติ)":"สร้างข้อเสนอนโยบายเวอร์ชันใหม่"}</legend>
   <p className="help">เมื่ออนุมัติ นโยบายเวอร์ชันใหม่จะใช้ตั้งแต่ปีงบประมาณที่ระบุ และนโยบายที่ใช้อยู่จะสิ้นสุดที่ปีก่อนหน้า · รายงานที่สิ้นสุดแล้วยังอ้างนโยบายเดิม</p>
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-po-ver">เวอร์ชัน</label><input id="stock-po-ver" maxLength={60} value={form.version} onChange={e=>setForm({...form,version:e.target.value})}/></div>
    <div className="field"><label htmlFor="stock-po-from">ปีงบประมาณที่ใช้ (พ.ศ.)</label><input id="stock-po-from" type="number" min={2500} max={3000} value={form.effectiveFromFiscalYear} onChange={e=>setForm({...form,effectiveFromFiscalYear:Number(e.target.value)})}/></div>
    <div className="field"><label htmlFor="stock-po-pass">เกณฑ์ผ่าน (คะแนนถ่วงน้ำหนักขั้นต่ำ %)</label><input id="stock-po-pass" type="number" min={0} max={100} step="0.01" value={form.passThreshold} onChange={e=>setForm({...form,passThreshold:Number(e.target.value)})}/></div>
    <div className="field"><label htmlFor="stock-po-cov">ความครอบคลุมขั้นต่ำ %</label><input id="stock-po-cov" type="number" min={0} max={100} step="0.01" value={form.minimumCoveragePercent} onChange={e=>setForm({...form,minimumCoveragePercent:Number(e.target.value)})}/></div>
    <div className="field stock-wide"><label htmlFor="stock-po-note">หมายเหตุข้อเสนอ</label><input id="stock-po-note" maxLength={2000} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></div>
   </div>
   <div className="table-scroll"><table className="data-table"><thead><tr><th>เกณฑ์</th><th className="num">น้ำหนักเกณฑ์</th></tr></thead>
    <tbody>{form.criteria.map((c,i)=><tr key={c.criterionCode}><td>{policy?.criteria.find(x=>x.criterionCode===c.criterionCode)?.label??c.criterionCode}</td>
     <td className="num"><input aria-label={`น้ำหนัก ${c.criterionCode}`} className="stock-qty-input" type="number" min={0} max={100} step="0.01" value={c.weight} onChange={e=>setForm({...form,criteria:form.criteria.map((x,j)=>j===i?{...x,weight:Number(e.target.value)}:x)})}/></td></tr>)}
     <tr><td><strong>รวม</strong></td><td className={"num "+(Math.abs(total-100)<0.001?"stock-good":"stock-low")} aria-live="polite">{total.toFixed(2)}%{Math.abs(total-100)<0.001?"":" · ต้องเท่ากับ 100%"}</td></tr></tbody></table></div>
   <div className="row stock-inline-actions"><button type="button" className="button secondary" onClick={()=>setForm(null)}>ยกเลิก</button>
    <button type="button" className="button secondary" onClick={()=>void save(false)}>{busy?"กำลังบันทึก…":"บันทึกข้อเสนอ"}</button>
    <button type="button" className="button" onClick={()=>void save(true)}>{busy?"กำลังอนุมัติ…":"บันทึกและอนุมัติ…"}</button></div>
  </fieldset>}
 </section>;
}
