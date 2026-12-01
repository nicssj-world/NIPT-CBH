"use client";
import {useState} from "react";
import Link from "next/link";
import type {ScanLot,ScanResult} from "../../../packages/stock/scan";
import {formatQuantity} from "../../../packages/stock/rules";
import {displayBe} from "../../../packages/domain/thai-date";
import {stockApi,errorText} from "./stock-api";
import {ScanBox} from "./scan-view";
import "../shared/console.css";
import "./stock.css";

// Port of Stock-BM components/batch-issue.tsx (labels kept): scan several boxes in a row, then issue them together. Each line
// is its own transaction; failed lines stay on the list. Owner 2026-12-01: the code scanned is the manufacturer's barcode.
type Line={key:string;itemCode:string;itemName:string;unit:string;lot:ScanLot;locationId:string;quantity:string;expiredConfirmed:boolean;overrideReason:string;error?:string};

export function BatchIssue(){
 const [lines,setLines]=useState<Line[]>([]),[purpose,setPurpose]=useState(""),[reference,setReference]=useState(""),[note,setNote]=useState("");
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState<{tone:"success"|"danger";text:string}|null>(null);
 async function add(code:string,symbologyId:string|null){
  setNotice(null);
  try{const r=await stockApi<ScanResult>("/api/stock/scan","POST",{code,symbologyId});
   if(r.kind!=="lot"){setNotice({tone:"danger",text:r.kind==="unknown"?`ไม่พบรหัส / Unknown code: ${code}`:r.kind==="item"?`${r.itemCode}: ไม่พบ lot จากบาร์โค้ดนี้ — ใช้หน้า สแกน / Scan เพื่อเลือก lot`:"บาร์โค้ดนี้ตรงกับหลายรายการ — ใช้หน้า สแกน / Scan"});return;}
   const lot=r.lot!;
   if(!lot.balances.length){setNotice({tone:"danger",text:`${r.itemCode} LOT ${lot.lotNumber} ไม่มีของคงเหลือ`});return;}
   setLines(l=>{const same=l.find(x=>x.lot.id===lot.id&&x.locationId===lot.suggestedLocationId);
    if(same)return l.map(x=>x===same?{...x,quantity:String(Number(x.quantity||0)+(r.defaultIssueQty??1))}:x);
    return [...l,{key:crypto.randomUUID(),itemCode:r.itemCode!,itemName:r.itemName!,unit:r.unit!,lot,locationId:lot.suggestedLocationId??lot.balances[0].locationId,quantity:String(r.defaultIssueQty??1),expiredConfirmed:false,overrideReason:""}];});
  }catch(e){setNotice({tone:"danger",text:errorText(e,"อ่าน QR ไม่สำเร็จ")});}
 }
 const patch=(key:string,p:Partial<Line>)=>setLines(l=>l.map(x=>x.key===key?{...x,...p}:x));
 async function submit(){
  setBusy(true);setNotice(null);
  try{const r=await stockApi<{results:{lotId:string;ok:boolean;error?:string}[]}>("/api/stock/issue/batch","POST",{purpose:purpose||null,reference:reference||null,note:note||null,
    lines:lines.map(l=>({lotId:l.lot.id,locationId:l.locationId,quantity:Number(l.quantity),expiredConfirmed:l.expiredConfirmed,overrideReason:l.overrideReason||null}))});
   const failed=r.results.map((x,i)=>({x,line:lines[i]})).filter(({x})=>!x.ok);
   setLines(failed.map(({x,line})=>({...line,error:x.error})));
   setNotice(failed.length?{tone:"danger",text:`สำเร็จ ${r.results.length-failed.length}, ไม่สำเร็จ ${failed.length} (ดูบรรทัดที่เหลือ)`}:{tone:"success",text:`ตัด stock สำเร็จ ${r.results.length} รายการ`});
  }catch(e){setNotice({tone:"danger",text:errorText(e,"ตัด stock ไม่สำเร็จ")});}finally{setBusy(false);}
 }
 return <section className="stock-console">
  <header className="stock-console-head"><div><Link href="/stock/scan" className="help">← สแกนเดี่ยว</Link><p className="stock-eyebrow">ตัด stock — batch</p><h1>ตัดหลายรายการ</h1>
   <p className="page-meta">ยิงบาร์โค้ดหลาย lot ต่อเนื่อง จะใส่ purpose หรือเว้นว่างก็ได้ แล้วตัดพร้อมกัน</p></div></header>
  <div aria-live="polite">{notice&&<p className={notice.tone==="success"?"notice success":"notice"} role={notice.tone==="danger"?"alert":"status"}>{notice.text}</p>}</div>
  <section className="stock-panel"><ScanBox onCode={(c,s)=>void add(c,s)} placeholder="ยิงบาร์โค้ด แล้ว Enter" clearAfterScan/></section>
  <section className="stock-panel">
   {!lines.length?<p className="help">ยังไม่มีรายการ — ยิงบาร์โค้ดด้านบน</p>:<ul className="stock-issue-list">{lines.map(l=><li key={l.key}>
    <div className="row stock-invoice-head"><div><strong>{l.itemCode} · {l.itemName}</strong><p className="help mono">LOT {l.lot.lotNumber} · EXP {displayBe(l.lot.expiryDate,"-")}{l.lot.expiryState==="expired"?" · หมดอายุ":""}</p></div>
     <button type="button" className="button secondary small" aria-label="ลบบรรทัด" onClick={()=>setLines(x=>x.filter(y=>y.key!==l.key))}>ลบ</button></div>
    <div className="form-grid">
     <div className="field"><label htmlFor={`stock-b-loc-${l.key}`}>Location</label><select id={`stock-b-loc-${l.key}`} value={l.locationId} onChange={e=>patch(l.key,{locationId:e.target.value})}>
      {l.lot.balances.map(b=><option key={b.locationId} value={b.locationId}>{b.locationCode} · {formatQuantity(b.onHand)} {l.unit}</option>)}</select></div>
     <div className="field"><label htmlFor={`stock-b-qty-${l.key}`}>{`จำนวน (${l.unit})`}</label><input id={`stock-b-qty-${l.key}`} type="number" min="0.001" step="0.001" value={l.quantity} onChange={e=>patch(l.key,{quantity:e.target.value})}/></div>
     <div className="field"><label htmlFor={`stock-b-ov-${l.key}`}>FEFO override reason</label><input id={`stock-b-ov-${l.key}`} maxLength={500} value={l.overrideReason} onChange={e=>patch(l.key,{overrideReason:e.target.value})}/></div>
     {l.lot.expiryState==="expired"&&<label className="stock-chip"><input type="checkbox" checked={l.expiredConfirmed} onChange={e=>patch(l.key,{expiredConfirmed:e.target.checked})}/> Lot นี้หมดอายุแล้ว ยืนยันการตัด stock</label>}
    </div>
    {l.error&&<p className="notice" role="alert">{l.error}</p>}
   </li>)}</ul>}
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-b-purpose">Purpose (optional)</label><input id="stock-b-purpose" maxLength={200} value={purpose} onChange={e=>setPurpose(e.target.value)} placeholder="เว้นว่างได้ เช่น NIPT run"/></div>
    <div className="field"><label htmlFor="stock-b-ref">Reference</label><input id="stock-b-ref" maxLength={200} value={reference} onChange={e=>setReference(e.target.value)}/></div>
    <div className="field stock-wide"><label htmlFor="stock-b-note">Note</label><input id="stock-b-note" maxLength={1000} value={note} onChange={e=>setNote(e.target.value)}/></div>
   </div>
   <div className="row stock-inline-actions"><button type="button" className="button" disabled={busy||!lines.length||lines.some(l=>!(Number(l.quantity)>0))} onClick={()=>void submit()}>{busy?"กำลังตัด…":"ตัด stock ทั้งหมด"}</button></div>
  </section>
 </section>;
}
