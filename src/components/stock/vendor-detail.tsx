"use client";
import {useCallback,useEffect,useState} from "react";
import Link from "next/link";
import {useRouter} from "next/navigation";
import type {StockVendor} from "../../../packages/stock/service";
import type {Receipt,VendorIssue} from "../../../packages/stock/receiving";
import type {AnnualRevision,Followup,Signer,Snapshot,TrendPoint} from "../../../packages/stock/evaluation";
import {CRITERION_LABELS,FOLLOWUP_STATUS_LABELS,ISSUE_CANCEL_REASON_LABELS,ISSUE_MANUAL_CANCEL_REASONS,ISSUE_RESOLUTION_ACTIONS,ISSUE_RESOLUTION_LABELS,ISSUE_SOURCE_LABELS,
 ISSUE_STATUS_LABELS,ISSUE_TYPE_LABELS,VENDOR_ISSUE_TYPES,ASSESSMENT_LABELS,ASSESSMENT_REASON_LABELS,fiscalYearBE} from "../../../packages/stock/vendor-vocab";
import {displayBe,displayBeDateTime} from "../../../packages/domain/thai-date";
import {ThaiDateInput} from "../shared/thai-date-input";
import {stockApi,errorText,uploadIssueEvidence} from "./stock-api";
import "../shared/console.css";
import "./stock.css";

// Port of Stock-BM app/(protected)/vendors/[id] with vendor-performance, annual-evaluation-panel, vendor-issue-panel,
// vendor-followup-panel and receipt-assessment-card (labels kept). Owner 2026-12-01: LAB_STAFF creates and finalizes reports.
type Notice={tone:"success"|"danger";text:string}|null;
const pct=(v:number|null|undefined)=>v==null?"—":`${Number(v).toFixed(2)}%`;

export function VendorDetail({vendor,canWrite,today}:{vendor:StockVendor;canWrite:boolean;today:string}){
 const router=useRouter(),currentFy=fiscalYearBE(today);
 const [fy,setFy]=useState(currentFy),[perf,setPerf]=useState<Snapshot|null>(null),[revs,setRevs]=useState<AnnualRevision[]>([]),[issues,setIssues]=useState<VendorIssue[]>([]);
 const [followups,setFollowups]=useState<Followup[]>([]),[receipts,setReceipts]=useState<Receipt[]>([]),[signers,setSigners]=useState<Signer[]>([]),[notice,setNotice]=useState<Notice>(null),[trend,setTrend]=useState<TrendPoint[]>([]);
 const loadAll=useCallback(async()=>{
  const [p,r,i,f,rc,tr]=await Promise.all([stockApi<Snapshot>(`/api/stock/vendors/${vendor.id}/performance?fy=${fy}`),stockApi<AnnualRevision[]>(`/api/stock/vendors/${vendor.id}/evaluations`),
   stockApi<VendorIssue[]>(`/api/stock/vendors/${vendor.id}/issues`),stockApi<Followup[]>(`/api/stock/vendors/${vendor.id}/followups`),stockApi<Receipt[]>(`/api/stock/vendors/${vendor.id}/receipts`),stockApi<TrendPoint[]>(`/api/stock/vendors/${vendor.id}/trend?fy=${fy}`)]);
  setPerf(p);setRevs(r);setIssues(i);setFollowups(f);setReceipts(rc);setTrend(tr);
 },[vendor.id,fy]);
 useEffect(()=>{let live=true;const go=async()=>{try{await loadAll();}catch(e){if(live)setNotice({tone:"danger",text:errorText(e,"โหลดข้อมูลผู้ขายไม่สำเร็จ")});}};void go();return()=>{live=false;};},[loadAll]);
 useEffect(()=>{if(!canWrite)return;let live=true;stockApi<Signer[]>("/api/stock/signers").then(s=>{if(live)setSigners(s);},()=>undefined);return()=>{live=false;};},[canWrite]);
 const done=async(text:string)=>{setNotice({tone:"success",text});try{await loadAll();}catch{/* the notice above already reports the change */}};
 const failed=(text:string)=>setNotice({tone:"danger",text});
 async function newDraft(){try{const r=await stockApi<{revisionId:string}>(`/api/stock/vendors/${vendor.id}/evaluations`,"POST",{fiscalYear:fy});router.push(`/stock/evaluations/${r.revisionId}`);}catch(e){failed(errorText(e,"สร้างฉบับร่างไม่สำเร็จ"));}}
 const yearRevs=revs.filter(r=>r.fiscalYear===fy),official=yearRevs.find(r=>r.isCurrent),draft=yearRevs.find(r=>r.status==="draft");
 return <section className="stock-console">
  <header className="stock-console-head"><div><Link href="/stock?view=vendors" className="help">← ผู้ขายทั้งหมด</Link><h1>{vendor.code} · {vendor.name}</h1>
   <p className="page-meta">ผลตรวจรับ ปัญหา และรายงานประเมิน 8 เกณฑ์ตามปีงบประมาณ (1 ต.ค. – 30 ก.ย.) · {vendor.isActive?"ใช้งาน":"ปิดการใช้งาน"}</p></div>
   <div className="row"><Link className="button secondary" href="/stock/policy">นโยบายประเมินผู้ขาย</Link><Link className="button secondary" href="/stock/signature">ตำแหน่งและลายเซ็นของฉัน</Link></div></header>
  <div aria-live="polite">{notice&&<p className={notice.tone==="success"?"notice success":"notice"} role={notice.tone==="danger"?"alert":"status"}>{notice.text}</p>}</div>
  <section className="stock-panel"><h3>ข้อมูลผู้ขาย</h3><dl className="stock-info">
   {([["เลขประจำตัวผู้เสียภาษี",vendor.taxId?`${vendor.taxId} · ${vendor.taxBranchCode==="00000"?"สำนักงานใหญ่ (00000)":vendor.taxBranchCode}`:"ไม่ระบุ"],["ผู้ติดต่อ",vendor.contactPerson??"ไม่ระบุ"],["โทรศัพท์",vendor.phone??"ไม่ระบุ"],
    ["อีเมล",vendor.email??"ไม่ระบุ"],["ที่อยู่",vendor.address??"ไม่ระบุ"],["แก้ไขล่าสุด",displayBeDateTime(vendor.updatedAt)]] as const).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
  </dl></section>
  <div className="row stock-fy"><label htmlFor="stock-fy">ปีงบประมาณ (พ.ศ.)</label><select id="stock-fy" aria-label="เลือกปีงบประมาณ" value={fy} onChange={e=>setFy(Number(e.target.value))}>
   {Array.from({length:6},(_,i)=>currentFy-i).map(y=><option key={y} value={y}>{y}</option>)}</select></div>
  {perf&&<Performance perf={perf} official={official??null} trend={trend} onYear={setFy} exportHref={`/api/stock/vendors/${vendor.id}/performance/export?fy=${fy}`}/>}
  <section className="stock-panel"><h3>รายงานประเมินประจำปี</h3>
   {canWrite&&<div className="row">{draft?<Link className="button" href={`/stock/evaluations/${draft.id}`}>เปิดฉบับร่าง ปี {fy}</Link>:<button type="button" className="button" onClick={()=>void newDraft()}>{official?"สร้างฉบับร่างใหม่ (แก้ไขรายงาน)":`สร้างรายงานประเมินปี ${fy}`}</button>}</div>}
   {!revs.length?<p className="help">ยังไม่มีรายงานประเมินของผู้ขายนี้</p>:<div className="table-scroll"><table className="data-table"><thead><tr><th>ปีงบประมาณ</th><th>ฉบับ</th><th>สถานะ</th><th>นโยบาย</th><th className="num">คะแนน</th><th>ผล</th><th>รายละเอียด</th></tr></thead>
    <tbody>{revs.map(r=>{const fz=r.frozen as {score?:number;result?:string}|null;return <tr key={r.id}><td>{r.fiscalYear}</td><td>{r.reportNumber??`ฉบับร่าง #${r.revisionNumber}`}{r.supersededBy&&<span className="help stock-sub">แทนที่ด้วย {r.supersededBy}</span>}</td>
     <td>{r.status==="final"?<span className="badge success">สิ้นสุดแล้ว</span>:<span className="badge warning">ฉบับร่าง</span>}</td><td>{r.policyVersion}{r.policyStatus==="proposed"&&<span className="help stock-sub">ข้อเสนอ ยังไม่อนุมัติ</span>}</td>
     <td className="num">{fz?.score!=null?pct(fz.score):"—"}</td><td>{fz?.result?<span className={"badge "+(fz.result==="pass"?"success":"danger")}>{fz.result==="pass"?"ผ่าน":"ไม่ผ่าน"}</span>:"—"}</td>
     <td><Link href={`/stock/evaluations/${r.id}`}>เปิด</Link></td></tr>;})}</tbody></table></div>}
  </section>
  <Followups vendorId={vendor.id} followups={followups} signers={signers} canWrite={canWrite} done={done} failed={failed}/>
  <Issues vendorId={vendor.id} issues={issues} canWrite={canWrite} done={done} failed={failed}/>
  <section className="stock-panel"><h3>ผลตรวจรับ</h3>
   {!receipts.length?<p className="help">ยังไม่มีการรับสินค้าจากผู้ขายนี้</p>:<div className="table-scroll"><table className="data-table"><thead><tr><th>เลขเหตุการณ์</th><th>วันที่รับ</th><th>ผลตรวจรับ</th><th>รายละเอียด</th></tr></thead>
    <tbody>{receipts.map(r=>{const a=r.assessment;return <tr key={r.id}><td className="mono">{r.eventNumber??"-"}</td><td>{displayBe(r.receivedDate)}</td>
     <td>{!a||a.status==="pending"?<span className="badge warning">รอประเมิน</span>:a.acceptanceDecision==="accepted"?<span className="badge success">รับสินค้า</span>:<span className="badge warning">รับสินค้าแบบมีเงื่อนไข</span>}</td>
     <td className="help">{a&&a.status==="completed"?[`${ASSESSMENT_LABELS.productCondition.title}: ${ASSESSMENT_LABELS.productCondition.options[a.productCondition!]}`,`${ASSESSMENT_LABELS.documentation.title}: ${ASSESSMENT_LABELS.documentation.options[a.documentation!]}`,
      `${ASSESSMENT_LABELS.itemCorrectness.title}: ${ASSESSMENT_LABELS.itemCorrectness.options[a.itemCorrectness!]}`,a.coldChainApplicable?`${ASSESSMENT_LABELS.coldChainCondition.title}: ${ASSESSMENT_LABELS.coldChainCondition.options[a.coldChainCondition!]}`:"Cold chain: ไม่เกี่ยวข้อง",
      `ข้อร้องเรียน: ${a.hasComplaint?"มี":"ไม่มี"}`,a.reasonCodes.length?`เหตุผลที่ยอมรับสินค้า: ${a.reasonCodes.map(c=>ASSESSMENT_REASON_LABELS[c as keyof typeof ASSESSMENT_REASON_LABELS]??c).join(", ")}`:"",a.note?`หมายเหตุ: ${a.note}`:""].filter(Boolean).join(" · "):"—"}</td></tr>;})}</tbody></table></div>}
  </section>
 </section>;
}

function Performance({perf,official,trend,onYear,exportHref}:{perf:Snapshot;official:AnnualRevision|null;trend:TrendPoint[];onYear:(fy:number)=>void;exportHref:string}){
 const fz=official?.frozen as {score?:number;result?:string}|null|undefined;
 return <section className="stock-panel"><h3>ผลตามเกณฑ์ 8 ข้อ (ข้อมูลสด)</h3>
  <div className="stock-metrics">
   <div className="stock-metric tone-neutral"><span className="stock-metric-label">การรับของ</span><strong className="num">{perf.activity.receipts}</strong><span className="help">Invoice {perf.activity.invoices}</span></div>
   <div className="stock-metric tone-neutral"><span className="stock-metric-label">ความครอบคลุมผลตรวจรับ</span><strong className="num">{perf.coverage.percentage==null?"—":pct(perf.coverage.percentage)}</strong>
    <span className="help">{perf.coverage.percentage==null?"ยังไม่มีการรับของที่ต้องประเมินในปีนี้":`ตรวจรับแล้ว ${perf.coverage.completed} · รอดำเนินการ ${perf.coverage.pending}`}</span></div>
   <div className={"stock-metric "+(perf.activity.openIssues?"tone-warning":"tone-ok")}><span className="stock-metric-label">ปัญหาที่เปิดอยู่</span><strong className="num">{perf.activity.openIssues}</strong><span className="help">ปัญหาที่แก้ไขแล้ว {perf.activity.resolvedIssues}</span></div>
   <div className={"stock-metric "+(fz?.result==="pass"?"tone-ok":fz?.result==="fail"?"tone-danger":"tone-neutral")}><span className="stock-metric-label">คะแนนอย่างเป็นทางการ</span><strong className="num">{fz?.score!=null?pct(fz.score):"—"}</strong>
    <span className="help">{fz?.result?`${official?.reportNumber} · ${fz.result==="pass"?"ผ่าน":"ไม่ผ่าน"}`:"ยังไม่มีรายงานอย่างเป็นทางการ"}</span></div>
  </div>
  <p className="help">ช่วงข้อมูล {displayBe(perf.coverage.startDate)} – {displayBe(perf.coverage.endDate)} · ตัวเลขนี้เป็นข้อมูลสด ไม่ใช่คะแนนอย่างเป็นทางการ</p>
  <div className="table-scroll"><table className="data-table"><thead><tr><th>เกณฑ์</th><th className="num">หลักฐาน</th><th className="num">ผล</th></tr></thead>
   <tbody>{perf.criteria.map(c=><tr key={c.criterionCode}><td>{c.displayOrder}. {CRITERION_LABELS[c.criterionCode]??c.criterionCode}{c.supplementaryCount?<span className="help stock-sub">ข้อร้องเรียนที่บันทึกเอง {c.supplementaryCount}</span>:null}</td>
    <td className="num">{c.applicable?`${c.numerator} / ${c.denominator}`:"N/A"}</td><td className="num">{c.applicable?pct(c.percentage):"N/A"}</td></tr>)}</tbody></table></div>
  <div className="row"><a className="button secondary small" href={exportHref}>ส่งออก CSV</a></div>
  <div className="stock-perf-charts">
   <div className="stock-donut-card"><h4>ความครอบคลุมผลตรวจรับ</h4><Donut value={perf.coverage.percentage}/>
    <p className="help">{perf.coverage.completed+perf.coverage.pending?`ตรวจรับแล้ว ${perf.coverage.completed} จาก ${perf.coverage.completed+perf.coverage.pending} ครั้งที่ต้องประเมิน`:"ยังไม่มีการรับของที่ต้องประเมินในปีนี้"}</p></div>
   <div className="stock-trend-card"><h4>แนวโน้ม 5 ปีงบประมาณ</h4>{trend.length>0&&<TrendChart points={trend}/>}
    <div className="table-scroll"><table className="data-table"><thead><tr><th>ปีงบประมาณ (พ.ศ.)</th><th className="num">การรับของ</th><th className="num">ปัญหา</th><th className="num">คะแนนอย่างเป็นทางการ</th></tr></thead>
     <tbody>{trend.map(t=><tr key={t.fiscalYear}><td><button type="button" className="stock-link" aria-current={t.fiscalYear===perf.fiscalYear?"true":undefined} onClick={()=>onYear(t.fiscalYear)}>{t.fiscalYear}</button></td>
      <td className="num">{t.receipts}</td><td className="num">{t.issues}</td><td className="num">{t.officialScore==null?"—":Number(t.officialScore).toFixed(2)}</td></tr>)}</tbody></table></div></div>
  </div>
 </section>;
}

/** BM Donut: the share of required receipts that have a completed assessment. */
function Donut({value}:{value:number|null}){
 const radius=44,circ=2*Math.PI*radius,filled=value==null?0:Math.max(0,Math.min(100,Number(value)));
 return <svg viewBox="0 0 120 120" className="stock-donut" role="img" aria-label={value==null?"ไม่มีข้อมูลความครอบคลุม":`ความครอบคลุม ${filled}%`}>
  <circle cx="60" cy="60" r={radius} fill="none" className="stock-donut-track" strokeWidth="14"/>
  <circle cx="60" cy="60" r={radius} fill="none" className="stock-donut-fill" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${(filled/100)*circ} ${circ}`} transform="rotate(-90 60 60)"/>
  <text x="60" y="66" textAnchor="middle" fontSize="20" fontWeight="700" className="stock-chart-ink">{value==null?"N/A":`${Number(filled.toFixed(2))}%`}</text>
 </svg>;
}
/** BM TrendChart: receipt and issue bars per fiscal year, with the official score as a line on a 0-100 axis. */
function TrendChart({points}:{points:TrendPoint[]}){
 const width=640,height=200,pad={l:36,r:36,t:22,b:28};
 const max=Math.max(1,...points.flatMap(p=>[p.receipts,p.issues])),slot=(width-pad.l-pad.r)/points.length;
 const y=(v:number)=>height-pad.b-(v/max)*(height-pad.t-pad.b),yScore=(v:number)=>height-pad.b-(v/100)*(height-pad.t-pad.b);
 const scored=points.filter(p=>p.officialScore!==null);
 const line=scored.map(p=>`${pad.l+slot*points.indexOf(p)+slot/2},${yScore(p.officialScore!)}`).join(" ");
 return <svg viewBox={`0 0 ${width} ${height}`} className="stock-trend" role="img" aria-label="กราฟแนวโน้มการรับของ ปัญหา และคะแนนรายปี">
  <line x1={pad.l} x2={width-pad.r} y1={height-pad.b} y2={height-pad.b} className="stock-chart-axis"/>
  {points.map((p,i)=>{const x=pad.l+slot*i,bar=slot*0.28;return <g key={p.fiscalYear}>
   <rect x={x+slot/2-bar-2} y={y(p.receipts)} width={bar} height={height-pad.b-y(p.receipts)} className="stock-chart-receipts" rx="2"><title>{`ปี ${p.fiscalYear}: การรับของ ${p.receipts}`}</title></rect>
   <rect x={x+slot/2+2} y={y(p.issues)} width={bar} height={height-pad.b-y(p.issues)} className="stock-chart-issues" rx="2"><title>{`ปี ${p.fiscalYear}: ปัญหา ${p.issues}`}</title></rect>
   <text x={x+slot/2} y={height-8} textAnchor="middle" fontSize="11" className="stock-chart-label">{p.fiscalYear}</text></g>;})}
  {line&&<polyline points={line} fill="none" className="stock-chart-score" strokeWidth="2.5"/>}
  {scored.map(p=><circle key={p.fiscalYear} cx={pad.l+slot*points.indexOf(p)+slot/2} cy={yScore(p.officialScore!)} r="4" className="stock-chart-score-dot"><title>{`ปี ${p.fiscalYear}: ${p.officialScore}`}</title></circle>)}
  <text x={pad.l-6} y={y(max)+4} textAnchor="end" fontSize="10" className="stock-chart-label">{max}</text><text x={width-pad.r+6} y={yScore(100)+4} fontSize="10" className="stock-chart-score-text">100</text>
  <g fontSize="11" className="stock-chart-label"><rect x={pad.l} y="0" width="10" height="10" className="stock-chart-receipts"/><text x={pad.l+14} y="9">การรับของ</text>
   <rect x={pad.l+90} y="0" width="10" height="10" className="stock-chart-issues"/><text x={pad.l+104} y="9">ปัญหา</text>
   <rect x={pad.l+160} y="0" width="10" height="10" className="stock-chart-score-dot"/><text x={pad.l+174} y="9">คะแนนทางการ</text></g>
 </svg>;
}

function Issues({vendorId,issues,canWrite,done,failed}:{vendorId:string;issues:VendorIssue[];canWrite:boolean;done:(t:string)=>Promise<void>;failed:(t:string)=>void}){
 const [type,setType]=useState<string>("complaint"),[desc,setDesc]=useState(""),[act,setAct]=useState<{issue:VendorIssue;kind:"resolve"|"cancel"}|null>(null);
 const [code,setCode]=useState(""),[note,setNote]=useState(""),[busy,setBusy]=useState(false);
 async function open(){setBusy(true);try{await stockApi(`/api/stock/vendors/${vendorId}/issues`,"POST",{issueType:type,description:desc});setDesc("");await done("บันทึกปัญหาแล้ว");}catch(e){failed(errorText(e));}finally{setBusy(false);}}
 async function submit(){
  if(!act)return;if(act.kind==="cancel"&&!window.confirm("ยืนยันยกเลิกปัญหานี้? การยกเลิกย้อนกลับไม่ได้"))return;setBusy(true);
  try{await stockApi(`/api/stock/vendors/${vendorId}/issues/${act.issue.id}`,"PATCH",act.kind==="resolve"?{action:"resolve",resolutionAction:code,note}:{action:"cancel",reason:code,note:note||null});
   setAct(null);setCode("");setNote("");await done(act.kind==="resolve"?"บันทึกการแก้ไขแล้ว":"ยกเลิกปัญหาแล้ว");}catch(e){failed(errorText(e));}finally{setBusy(false);}
 }
 return <section className="stock-panel"><h3>ปัญหาผู้ขาย</h3>
  {canWrite&&<details className="stock-details"><summary>บันทึกปัญหาเพิ่มเติม</summary><div className="form-grid">
   <div className="field"><label htmlFor="stock-is-type">ประเภทปัญหา</label><select id="stock-is-type" value={type} onChange={e=>setType(e.target.value)}>{VENDOR_ISSUE_TYPES.map(t=><option key={t} value={t}>{ISSUE_TYPE_LABELS[t]}</option>)}</select></div>
   <div className="field stock-wide"><label htmlFor="stock-is-desc">รายละเอียด</label><textarea id="stock-is-desc" rows={2} maxLength={2000} value={desc} onChange={e=>setDesc(e.target.value)}/></div></div>
   <div className="row stock-inline-actions"><button type="button" className="button" disabled={busy||!desc.trim()} onClick={()=>void open()}>เปิดปัญหา</button></div></details>}
  {!issues.length?<p className="help">ยังไม่มีปัญหาผู้ขาย</p>:<ul className="stock-issue-list">{issues.map(i=><li key={i.id}>
   <div className="row stock-invoice-head"><div><strong>{ISSUE_TYPE_LABELS[i.issueType]??i.issueType}</strong> <span className={"badge "+(i.status==="open"?"warning":i.status==="resolved"?"success":"neutral")}>{ISSUE_STATUS_LABELS[i.status]}</span>
    <p className="help">{ISSUE_SOURCE_LABELS[i.sourceKind]??i.sourceKind} · {displayBeDateTime(i.openedAt)} · {i.openedByName}{i.eventNumber?` · ${i.eventNumber}`:""}{i.invoiceNo?` · Invoice ${i.invoiceNo}`:""}</p></div>
    {canWrite&&i.status==="open"&&<div className="row"><button type="button" className="button secondary small" onClick={()=>{setAct({issue:i,kind:"resolve"});setCode("");setNote("");}}>ยืนยันว่าแก้ไขแล้ว</button>
     <button type="button" className="button secondary small" onClick={()=>{setAct({issue:i,kind:"cancel"});setCode("");setNote("");}}>ยกเลิกปัญหา</button></div>}</div>
   <p>{i.description}</p>
   <Evidence issue={i} canWrite={canWrite} done={done} failed={failed}/>
   {i.resolutionAction&&<p className="help"><strong>{ISSUE_RESOLUTION_LABELS[i.resolutionAction]??i.resolutionAction}</strong>{i.resolutionNote?` — ${i.resolutionNote}`:""}</p>}
   {i.status==="cancelled"&&i.cancelledReason&&<p className="help">ยกเลิก: {ISSUE_CANCEL_REASON_LABELS[i.cancelledReason]??i.cancelledReason}{i.cancelledNote?` — ${i.cancelledNote}`:""}</p>}
   {act?.issue.id===i.id&&<div className="stock-panel"><h4>{act.kind==="resolve"?"บันทึกการแก้ไขปัญหา":"ยกเลิกปัญหานี้"}</h4><div className="form-grid">
    <div className="field"><label htmlFor="stock-is-act">{act.kind==="resolve"?"วิธีดำเนินการ":"เหตุผล"}</label><select id="stock-is-act" value={code} onChange={e=>setCode(e.target.value)}><option value="">ไม่ระบุ</option>
     {(act.kind==="resolve"?ISSUE_RESOLUTION_ACTIONS:ISSUE_MANUAL_CANCEL_REASONS).map(c=><option key={c} value={c}>{(act.kind==="resolve"?ISSUE_RESOLUTION_LABELS:ISSUE_CANCEL_REASON_LABELS)[c]}</option>)}</select></div>
    <div className="field stock-wide"><label htmlFor="stock-is-note">{act.kind==="resolve"?"รายละเอียดการแก้ไข":"ระบุเหตุผลอื่น"}</label><textarea id="stock-is-note" rows={2} maxLength={2000} value={note} onChange={e=>setNote(e.target.value)}/></div></div>
    <div className="row stock-inline-actions"><button type="button" className="button secondary" onClick={()=>setAct(null)}>ปิด</button><button type="button" className="button" disabled={busy||!code||(act.kind==="resolve"&&!note.trim())} onClick={()=>void submit()}>ดำเนินการ</button></div></div>}
  </li>)}</ul>}
 </section>;
}

function Followups({vendorId,followups,signers,canWrite,done,failed}:{vendorId:string;followups:Followup[];signers:Signer[];canWrite:boolean;done:(t:string)=>Promise<void>;failed:(t:string)=>void}){
 const [edit,setEdit]=useState<Followup|null>(null),[form,setForm]=useState({status:"open",responsibleUserId:"",dueDate:"",actionPlan:"",resolutionNote:""}),[busy,setBusy]=useState(false);
 function start(f:Followup){setEdit(f);setForm({status:f.status,responsibleUserId:f.responsibleUserId??"",dueDate:f.dueDate??"",actionPlan:f.actionPlan??"",resolutionNote:f.resolutionNote??""});}
 async function save(){
  if(!edit)return;
  if(form.status!=="open"&&(!form.responsibleUserId||!form.dueDate||!form.actionPlan.trim())){failed("กรุณาเลือกผู้รับผิดชอบ วันครบกำหนด และระบุแผนแก้ไข");return;}
  if(form.status==="closed"&&!form.resolutionNote.trim()){failed("กรุณาบันทึกผลการแก้ไขก่อนปิดงาน");return;}
  setBusy(true);
  try{await stockApi(`/api/stock/vendors/${vendorId}/followups/${edit.id}`,"PATCH",{status:form.status,responsibleUserId:form.responsibleUserId||null,dueDate:form.dueDate||null,actionPlan:form.actionPlan,resolutionNote:form.resolutionNote,expectedUpdatedAt:edit.updatedAt});
   setEdit(null);await done("บันทึกการติดตามผลแล้ว");}catch(e){failed(errorText(e,"บันทึกไม่สำเร็จ"));}finally{setBusy(false);}
 }
 return <section className="stock-panel"><h3>ติดตามผลประเมินผู้ขายที่ไม่ผ่าน</h3>
  {!followups.length?<p className="help">ไม่มีรายงานที่ประเมินไม่ผ่าน</p>:<ul className="stock-issue-list">{followups.map(f=><li key={f.id}>
   <div className="row stock-invoice-head"><div><strong>รายงานประเมิน {f.reportNumber} · ปี {f.fiscalYear}</strong> <span className={"badge "+(f.status==="closed"?"success":f.status==="in_progress"?"info":"warning")}>{f.status==="open"?"รอมอบหมาย":f.status==="in_progress"?"กำลังแก้ไข":"ปิดงานแล้ว"}</span>
    <p className="help">ผู้รับผิดชอบ {f.responsibleName??"ยังไม่กำหนด"} · ครบกำหนด {displayBe(f.dueDate,"ยังไม่กำหนด")}{f.status!=="closed"&&f.dueDate&&f.dueDate<new Date().toISOString().slice(0,10)?" · เกินกำหนด":""}</p></div>
    {canWrite&&<button type="button" className="button secondary small" onClick={()=>start(f)}>จัดการงานติดตาม</button>}</div>
   {f.actionPlan&&<p>แผนการแก้ไข: {f.actionPlan}</p>}{f.resolutionNote&&<p className="help">ผลการแก้ไข: {f.resolutionNote}</p>}
   {edit?.id===f.id&&<div className="stock-panel"><div className="form-grid">
    <div className="field"><label htmlFor="stock-fu-status">สถานะ</label><select id="stock-fu-status" value={form.status} onChange={e=>setForm({...form,status:e.target.value})}>{(["open","in_progress","closed"] as const).map(s=><option key={s} value={s}>{FOLLOWUP_STATUS_LABELS[s]}</option>)}</select></div>
    <div className="field"><label htmlFor="stock-fu-owner">ผู้รับผิดชอบ</label><select id="stock-fu-owner" value={form.responsibleUserId} onChange={e=>setForm({...form,responsibleUserId:e.target.value})}><option value="">เลือกผู้รับผิดชอบ</option>{signers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
    <div className="field"><label htmlFor="stock-fu-due">วันครบกำหนด</label><ThaiDateInput id="stock-fu-due" value={form.dueDate} onChange={v=>setForm({...form,dueDate:v})}/></div>
    <div className="field stock-wide"><label htmlFor="stock-fu-plan">แผนการแก้ไข</label><textarea id="stock-fu-plan" rows={2} maxLength={4000} value={form.actionPlan} onChange={e=>setForm({...form,actionPlan:e.target.value})}/></div>
    {form.status==="closed"&&<div className="field stock-wide"><label htmlFor="stock-fu-res">ผลการแก้ไข</label><textarea id="stock-fu-res" rows={2} maxLength={4000} value={form.resolutionNote} onChange={e=>setForm({...form,resolutionNote:e.target.value})}/></div>}
   </div><div className="row stock-inline-actions"><button type="button" className="button secondary" onClick={()=>setEdit(null)}>ยกเลิก</button><button type="button" className="button" disabled={busy} onClick={()=>void save()}>{busy?"กำลังบันทึก…":"บันทึกงานติดตาม"}</button></div></div>}
  </li>)}</ul>}
 </section>;
}

/** หลักฐานของปัญหานี้ (BM AttachmentList, kind vendor-issue-evidence): images or PDF, added while the issue is open. */
function Evidence({issue,canWrite,done,failed}:{issue:VendorIssue;canWrite:boolean;done:(t:string)=>Promise<void>;failed:(t:string)=>void}){
 const [busy,setBusy]=useState(false);
 const kb=(n:number)=>n>=1048576?`${(n/1048576).toFixed(1)} MB`:`${Math.max(1,Math.round(n/1024))} KB`;
 async function add(files:FileList|null){if(!files?.length)return;setBusy(true);
  try{for(const f of Array.from(files))await uploadIssueEvidence(f,issue.id);await done("แนบหลักฐานแล้ว");}catch(e){failed(errorText(e,"อัปโหลดไม่สำเร็จ"));}finally{setBusy(false);}}
 async function remove(id:string){if(!window.confirm("นำไฟล์นี้ออก?"))return;setBusy(true);try{await stockApi(`/api/stock/issue-evidence/${id}`,"DELETE");await done("นำไฟล์ออกแล้ว");}catch(e){failed(errorText(e));}finally{setBusy(false);}}
 if(!issue.evidence.length&&!(canWrite&&issue.status==="open"))return null;
 return <div className="stock-evidence"><span className="label">หลักฐานของปัญหานี้</span>
  {issue.evidence.length>0&&<ul className="stock-plain-list">{issue.evidence.map(e=><li key={e.id}><a href={`/api/stock/issue-evidence/${e.id}/file`} target="_blank" rel="noopener">{e.originalName}</a>
   <span className="help">{kb(e.byteSize)} · {displayBeDateTime(e.uploadedAt)} · {e.uploadedByName}</span>{canWrite&&<button type="button" className="button secondary small" disabled={busy} onClick={()=>void remove(e.id)}>นำออก</button>}</li>)}</ul>}
  {canWrite&&issue.status==="open"&&<label className="button secondary small stock-file-button">{busy?"กำลังอัปโหลด…":"แนบหลักฐาน (รูปหรือ PDF)"}
   <input type="file" hidden accept="image/jpeg,image/png,image/webp,image/heic,application/pdf" multiple disabled={busy} onChange={e=>{void add(e.target.files);e.target.value="";}}/></label>}
 </div>;
}
