"use client";
import {useState} from "react";
import Link from "next/link";
import type {ScanResult} from "../../../packages/stock/scan";
import {formatQuantity} from "../../../packages/stock/rules";
import {displayBe} from "../../../packages/domain/thai-date";
import {useCameraScanner} from "./camera-scanner";
import {stockApi,errorText} from "./stock-api";
import {ExpiryBadge} from "./stock-badges";
import "../shared/console.css";
import "./stock.css";

// Port of Stock-BM components/scan-view.tsx (labels kept). Owner 2026-12-01: no stock QR stickers — the code scanned is the
// manufacturer's barcode on the box (GS1 or other), by camera or by a USB scanner typing into the box.
type Issued={itemCode:string;itemName:string;lotNumber:string;locationCode:string;quantity:number;unit:string};
type ItemOption={id:string;itemCode:string;name:string};

/** The shared scan box: text field (USB scanner / typing + Enter) and the camera. */
export function ScanBox({onCode,placeholder="QR / barcode",busy=false,clearAfterScan=false}:{onCode:(code:string,symbologyId:string|null)=>void;placeholder?:string;busy?:boolean;clearAfterScan?:boolean}){
 const [code,setCode]=useState(""),[error,setError]=useState("");
 const {cameraOn,starting,toggle,videoRef}=useCameraScanner({stopOnScan:true,onError:setError,onScan:(text,details)=>{setCode(clearAfterScan?"":text);setError("");onCode(text,details?.symbologyId??null);}});
 return <div className="stock-scanbox">
  <form className="row stock-scan-form" onSubmit={e=>{e.preventDefault();if(code.trim()){onCode(code.trim(),null);if(clearAfterScan)setCode("");}}}>
   <input autoFocus className="mono stock-scan-input" value={code} onChange={e=>setCode(e.target.value)} placeholder={placeholder} aria-label="บาร์โค้ด"/>
   <button className="button" disabled={busy||!code.trim()}>Resolve</button>
   <button type="button" className="button secondary" onClick={toggle}>{cameraOn?"Stop camera":starting?"Opening...":"Camera"}</button>
  </form>
  {error&&<p className="notice" role="alert">{error}</p>}
  {cameraOn&&<div className="stock-camera"><div className="stock-camera-frame" aria-hidden="true"/><video ref={videoRef} autoPlay muted playsInline/></div>}
 </div>;
}

export function ScanView({items,canWrite}:{items:ItemOption[];canWrite:boolean}){
 const [result,setResult]=useState<ScanResult|null>(null),[issued,setIssued]=useState<Issued|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const [linkItem,setLinkItem]=useState(""),[lastSymbology,setLastSymbology]=useState<string|null>(null);
 async function resolve(code:string,symbologyId:string|null){
  setError("");setIssued(null);setBusy(true);setLastSymbology(symbologyId);
  try{setResult(await stockApi<ScanResult>("/api/stock/scan","POST",{code,symbologyId}));}catch(e){setError(errorText(e,"Scan failed"));}finally{setBusy(false);}
 }
 async function quickIssue(lotId:string){
  setError("");setBusy(true);
  try{setIssued(await stockApi<Issued>("/api/stock/scan/quick-issue","POST",{lotId}));setResult(null);}catch(e){setError(errorText(e,"Quick issue failed"));}finally{setBusy(false);}
 }
 async function link(){
  if(!result||!linkItem)return;setBusy(true);setError("");
  try{await stockApi("/api/stock/item-barcodes","POST",{itemId:linkItem,barcode:result.code,symbology:lastSymbology});await resolve(result.code,lastSymbology);}catch(e){setError(errorText(e));setBusy(false);}
 }
 const p=result?.parsed;
 return <section className="stock-console">
  <header className="stock-console-head"><div><Link href="/stock" className="help">← น้ำยาและวัสดุ</Link><p className="stock-eyebrow">Scanner / point of action</p><h1>สแกน / Scan</h1>
   <p className="page-meta">สแกนบาร์โค้ดผู้ผลิตบนกล่องน้ำยา แล้วไปยัง action ที่ถูกต้องได้ทันที</p></div>
   {canWrite&&<Link className="button secondary" href="/stock/scan/batch">ตัดหลายรายการ</Link>}</header>
  <div className="stock-scan-layout">
   <section className="stock-panel"><h3>ระบุ lot จากบาร์โค้ด</h3>
    <ScanBox onCode={(c,s)=>void resolve(c,s)} busy={busy}/>
    <p className="help">1. สแกนบาร์โค้ดบนกล่อง · 2. ตรวจผลที่พบ · 3. เลือก action — บาร์โค้ดถูกจำไว้ตอนรับของ หรือผูกเองได้เมื่อระบบยังไม่รู้จัก</p>
    {error&&<p className="notice" role="alert">{error}</p>}
   </section>
   <aside className="stock-scan-aside">
    {issued&&<p className="notice success" role="status">ตัด stock แล้ว: <strong className="mono">{issued.itemCode} LOT {issued.lotNumber}</strong> · {formatQuantity(issued.quantity)} {issued.unit} จาก {issued.locationCode}</p>}
    {result&&<section className="stock-panel">
     {p?.standard&&<p className="help">{p.standard.toUpperCase()}{p.gtin?` · GTIN ${p.gtin}`:""}{p.lot?` · LOT ${p.lot}`:""}{p.expiry?` · EXP ${displayBe(p.expiry)}`:""}{p.serial?` · SN ${p.serial}`:""}</p>}
     {result.kind==="unknown"&&<>
      <p className="notice warning-notice">ไม่พบรหัส / Unknown code: <span className="mono">{result.code}</span></p>
      {canWrite&&<div className="field"><label htmlFor="stock-scan-link">ผูกบาร์โค้ดนี้กับรายการน้ำยา</label>
       <div className="row"><select id="stock-scan-link" value={linkItem} onChange={e=>setLinkItem(e.target.value)}><option value="">เลือก item</option>{items.map(i=><option key={i.id} value={i.id}>{i.itemCode} · {i.name}</option>)}</select>
        <button type="button" className="button secondary" disabled={busy||!linkItem} onClick={()=>void link()}>ผูกบาร์โค้ด</button></div>
       <p className="help">บาร์โค้ด GS1 จะจำเฉพาะ GTIN จึงใช้ได้กับทุก Lot ของสินค้าเดียวกัน</p></div>}
     </>}
     {result.kind==="ambiguous"&&<><p className="notice warning-notice">บาร์โค้ดนี้ตรงกับหลายรายการ — เลือกรายการที่ถูกต้อง</p>
      <ul className="stock-plain-list">{result.candidates!.map(c=><li key={(c.lotId??"")+c.itemId}><span>{c.itemCode} · {c.itemName}{c.lotNumber?` · LOT ${c.lotNumber}`:""}</span>
       {c.lotId?<Link className="button secondary small" href={`/stock?view=movements&mode=issue&lotId=${c.lotId}`}>Issue</Link>:<Link className="button secondary small" href={`/stock?view=movements&mode=receive&itemId=${c.itemId}`}>Receive</Link>}</li>)}</ul></>}
     {(result.kind==="lot"||result.kind==="item")&&<>
      <p className="stock-eyebrow">{result.kind==="lot"?"lot":"item"}</p><h3>{result.itemCode} · {result.itemName}</h3>
      {result.lot&&<LotLine lot={result.lot} unit={result.unit!}/>}
      {result.kind==="lot"&&canWrite&&<div className="row">
       {result.lot!.expiryState!=="expired"&&result.lot!.totalOnHand>0&&<button type="button" className="button" disabled={busy} onClick={()=>void quickIssue(result.lot!.id)}>Quick issue · {formatQuantity(result.defaultIssueQty??1)} {result.unit}</button>}
       <Link className="button secondary" href={`/stock?view=movements&mode=issue&lotId=${result.lot!.id}${result.lot!.suggestedLocationId?`&locationId=${result.lot!.suggestedLocationId}`:""}`}>Issue</Link>
       <Link className="button secondary" href={`/stock?view=movements&mode=move&lotId=${result.lot!.id}${result.lot!.suggestedLocationId?`&locationId=${result.lot!.suggestedLocationId}`:""}`}>Move</Link>
       <Link className="button secondary" href={`/stock?view=movements&mode=receive&itemId=${result.itemId}`}>Receive</Link></div>}
      {result.kind==="lot"&&result.defaultIssueQty==null&&<p className="help">item นี้ยังไม่ได้ตั้ง Default issue qty — Quick issue ใช้ 1 {result.unit}</p>}
      {result.kind==="item"&&<>{p?.lot&&<p className="notice warning-notice">ยังไม่มี LOT {p.lot} ในคลัง — รับเข้าก่อน หรือเลือก lot ที่มีของ</p>}
       {result.lots!.length?<ul className="stock-plain-list">{result.lots!.map(l=><li key={l.id}><LotLine lot={l} unit={result.unit!}/>
        {canWrite&&<Link className="button secondary small" href={`/stock?view=movements&mode=issue&lotId=${l.id}${l.suggestedLocationId?`&locationId=${l.suggestedLocationId}`:""}`}>Issue</Link>}</li>)}</ul>:<p className="help">ยังไม่มี stock ของรายการนี้</p>}
       {canWrite&&<Link className="button secondary" href={`/stock?view=movements&mode=receive&itemId=${result.itemId}`}>Receive</Link>}</>}
     </>}
    </section>}
   </aside>
  </div>
 </section>;
}
function LotLine({lot,unit}:{lot:NonNullable<ScanResult["lot"]>;unit:string}){
 return <span className="stock-lot-line"><span className="mono">LOT {lot.lotNumber}</span> <ExpiryBadge state={lot.expiryState}/> <span className="help">EXP {displayBe(lot.expiryDate,"-")} · {formatQuantity(lot.totalOnHand)} {unit}{lot.balances.length?` · ${lot.balances.map(b=>`${b.locationCode} ${formatQuantity(b.onHand)}`).join(", ")}`:""}</span></span>;
}
