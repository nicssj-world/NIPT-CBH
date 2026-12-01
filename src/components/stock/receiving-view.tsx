"use client";
import {useCallback,useEffect,useMemo,useState} from "react";
import type {Invoice,Receipt,ReceivingWorkspace} from "../../../packages/stock/receiving";
import {ACCEPTANCE_REASON_CODES,ACCEPTANCE_REASON_LABELS,CLOSURE_STATE_LABELS,INVOICE_STATUS_LABELS,remainingShelfLife,torExpiryCompliance,type AcceptanceReasonCode} from "../../../packages/stock/vendor-vocab";
import {displayBe} from "../../../packages/domain/thai-date";
import {formatQuantity} from "../../../packages/stock/rules";
import {ThaiDateInput} from "../shared/thai-date-input";
import {stockApi,errorText} from "./stock-api";
import {LabFailure} from "../p4/lab-api";
import {AssessmentDialog,type AssessmentContext} from "./assessment-dialog";
import {ScanBox} from "./scan-view";
import type {ScanResult} from "../../../packages/stock/scan";
import {matchSupplierBillRow,supplierBillNote,type SupplierBillImport} from "../../../packages/stock/supplier-bill";
import {SupplierBillChecklist,SupplierBillUpload,SupplierCodesPanel,type ImportedLotState} from "./supplier-bill-import";
import {importSupplierBillFile} from "./stock-api";

// รับของแบบใบส่งของ (Owner 2026-12-01, round S2): port of Stock-BM receive-wizard.tsx, receipt-draft.tsx and invoice-editor.tsx
// (labels kept). Barcode scanning came with round S3, the Supplier Bill import with round S4.
type Saved=(text:string)=>Promise<void>;
type Failed=(text:string)=>void;
type LineBarcode={raw:string;symbology:string|null;standard:"gs1"|"hibc"|null;gtin:string|null;lot:string|null;expiry:string|null};
type Line={key:string;importKey:string|null;expectedQty:number|null;barcode:LineBarcode|null;invoiceLineId:string|null;stockItemId:string;lotNumber:string;expiryDate:string;locationId:string;receivedQty:string;acceptanceReasonCode:AcceptanceReasonCode|null;acceptanceReasonNote:string};
const blankLine=():Line=>({key:crypto.randomUUID(),importKey:null,expectedQty:null,barcode:null,invoiceLineId:null,stockItemId:"",lotNumber:"",expiryDate:"",locationId:"",receivedQty:"",acceptanceReasonCode:null,acceptanceReasonNote:""});

export function contextFor(r:Receipt,data:ReceivingWorkspace):AssessmentContext{
 const v=data.vendors.find(x=>x.id===r.vendorId),inv=data.invoices.find(i=>i.id===r.invoiceId);
 return {receiptId:r.id,label:r.eventNumber??r.receiptNo??r.id.slice(0,8),vendorLabel:v?`${v.code} · ${v.name}`:"-",receivedDate:displayBe(r.receivedDate),existing:r.assessment,
  quantities:r.lines.map(l=>{const it=data.items.find(i=>i.id===l.stockItemId);return {label:`${it?`${it.catalogNo?`REF ${it.catalogNo} · `:""}${it.name}`:l.stockItemId} · Lot ${l.lotNumber??"-"}`,unit:it?.unit??"",received:l.receivedQty,
   expected:inv?.lines.find(x=>x.id===l.invoiceLineId)?.expectedQty??l.expectedQty};})};
}

export function ReceivingView({canWrite,saved,failed}:{canWrite:boolean;saved:Saved;failed:Failed}){
 const [data,setData]=useState<ReceivingWorkspace|null>(null),[assess,setAssess]=useState<AssessmentContext|null>(null);
 const load=useCallback(async()=>{try{setData(await stockApi<ReceivingWorkspace>("/api/stock/receiving"));}catch(e){failed(errorText(e,"โหลดข้อมูลรับของไม่สำเร็จ"));}},[failed]);
 useEffect(()=>{let live=true;stockApi<ReceivingWorkspace>("/api/stock/receiving").then(d=>{if(live)setData(d);},e=>{if(live)failed(errorText(e,"โหลดข้อมูลรับของไม่สำเร็จ"));});return()=>{live=false;};},[failed]);
 const done=async(text:string)=>{await load();await saved(text);};
 if(!data)return <p className="help">กำลังโหลด…</p>;
 const drafts=data.receipts.filter(r=>r.status==="draft"),pending=data.receipts.filter(r=>r.status==="confirmed"&&r.assessment?.status==="pending");
 return <div className="stock-view">
  <header className="stock-head"><div><p className="stock-eyebrow">Receiving</p><h2>รับของ / Receiving</h2><p className="page-meta">รับสินค้าตามใบส่งของ ตรวจอายุคงเหลือตามเกณฑ์ TOR (&gt; 6 เดือน) แล้วประเมินการรับสินค้า</p></div></header>
  {pending.length>0&&<section className="stock-panel stock-pending"><h3>การประเมินที่รอดำเนินการ (Pending) · {pending.length}</h3>
   <ul className="stock-plain-list">{pending.map(r=>{const v=data.vendors.find(x=>x.id===r.vendorId);return <li key={r.id}><span>{r.eventNumber??r.receiptNo??r.id.slice(0,8)} · {v?.name??"-"} · {displayBe(r.receivedDate)}</span>
    {canWrite&&<button type="button" className="button secondary small" onClick={()=>setAssess(contextFor(r,data))}>ประเมิน</button>}</li>;})}</ul></section>}
  {canWrite&&<ReceiveForm data={data} done={done} failed={failed} onConfirmed={r=>setAssess(contextFor(r,data))} reload={load}/>}
  {drafts.length>0&&<DraftList data={data} canWrite={canWrite} done={done} failed={failed} onConfirmed={(id,d)=>{const r=d.receipts.find(x=>x.id===id);if(r)setAssess(contextFor(r,d));}} reload={load}/>}
  <Invoices data={data} canWrite={canWrite} done={done} failed={failed}/>
  <SupplierCodesPanel data={data} canWrite={canWrite} onSaved={(d,text)=>{setData(d);void saved(text);}} onError={failed}/>
  <RecentReceipts data={data} canWrite={canWrite} onRevise={r=>setAssess(contextFor(r,data))}/>
  {assess&&<AssessmentDialog context={assess} onClose={()=>setAssess(null)} onSaved={async text=>{setAssess(null);await done(text);}}/>}
 </div>;
}

function TorBadge({expiry,received}:{expiry:string;received:string}){
 if(!expiry)return null;const c=torExpiryCompliance(expiry,received),days=remainingShelfLife(expiry,received);
 return c==="compliant"?<span className="badge success">✓ ผ่านเกณฑ์ TOR (&gt; 6 เดือน)</span>:<span className="badge danger">⚠ ไม่ผ่าน TOR · เหลือ {days} วัน</span>;
}

function ReceiveForm({data,done,failed,onConfirmed,reload}:{data:ReceivingWorkspace;done:Saved;failed:Failed;onConfirmed:(r:Receipt)=>void;reload:()=>Promise<void>}){
 const [vendorId,setVendorId]=useState(""),[invoiceId,setInvoiceId]=useState(""),[receiptNo,setReceiptNo]=useState(""),[note,setNote]=useState("");
 const [lines,setLines]=useState<Line[]>([]),[editor,setEditor]=useState<Line>(blankLine()),[busy,setBusy]=useState(false),[itemSearch,setItemSearch]=useState("");
 const [importedBill,setImportedBill]=useState<SupplierBillImport|null>(null),[importedLots,setImportedLots]=useState<ImportedLotState[]>([]),[importLocationId,setImportLocationId]=useState(""),[editingImportKey,setEditingImportKey]=useState<string|null>(null);
 const pendingImportCount=importedLots.filter(e=>e.status==="pending").length;
 const received=data.today;
 const invoices=data.invoices.filter(i=>i.vendorId===vendorId&&(i.status==="open"||i.status==="draft"));
 const invoice=invoices.find(i=>i.id===invoiceId);
 const item=data.items.find(i=>i.id===editor.stockItemId);
 const items=useMemo(()=>{const t=itemSearch.trim().toLowerCase();return data.items.filter(i=>!t||`${i.itemCode} ${i.name} ${i.catalogNo??""}`.toLowerCase().includes(t)).sort((a,b)=>Number(b.vendorIds.includes(vendorId))-Number(a.vendorIds.includes(vendorId)));},[data.items,itemSearch,vendorId]);
 const tor=editor.expiryDate?torExpiryCompliance(editor.expiryDate,received):"not_applicable";
 const patch=(p:Partial<Line>)=>setEditor(e=>({...e,...p}));
 function editorError(){
  if(invoice&&!editor.invoiceLineId)return "กรุณาเลือกรายการในใบส่งของ หรือเลือก “ไม่ผูกใบส่งของ”";
  if(!item)return "กรุณาเลือก Item / Catalog-REF จาก Item Master — แตะสินค้าที่พบในผลค้นหาเพื่อยืนยันการเลือก";
  if(item.trackLot&&!editor.lotNumber.trim())return "กรุณาระบุ Lot";
  if(item.trackExpiry&&!editor.expiryDate)return "กรุณาระบุวันหมดอายุ";
  if(!editor.locationId)return "กรุณาเลือก location";
  if(!(Number(editor.receivedQty)>0))return "กรุณาระบุจำนวนที่ได้รับจริง (มากกว่า 0)";
  if(tor==="not_compliant"&&(!editor.acceptanceReasonCode||(editor.acceptanceReasonCode==="other"&&!editor.acceptanceReasonNote.trim())))return "กรุณาระบุเหตุผลการยอมรับสินค้าที่ไม่ผ่านเกณฑ์ TOR ให้ครบ";
  return null;
 }
 function addLine(){const err=editorError();if(err){failed(err);return;}
  const importedLot=editingImportKey?importedLots.find(e=>e.lot.key===editingImportKey&&e.status==="pending")??null:null;
  const line={...editor,importKey:importedLot?.lot.key??null,expectedQty:editor.invoiceLineId?null:importedLot?.lot.quantity??null};
  if(importedLot)markImported(importedLot.lot.key,"received",line.key);
  setEditingImportKey(null);setLines(l=>[...l,line]);setEditor({...blankLine(),locationId:editor.locationId});setItemSearch("");}
 // ── Supplier Bill (.xlsx) import (BM receive-wizard, round S4) ──
 const markImported=(lotKey:string,status:ImportedLotState["status"],lineKey:string|null)=>setImportedLots(c=>c.map(e=>e.lot.key===lotKey?{...e,status,lineKey}:e));
 async function importBill(file:File){
  const bill=await importSupplierBillFile<SupplierBillImport>(file,vendorId);
  const billNo=bill.invoiceNumber.trim().toLocaleUpperCase("en-US");
  if(data.receipts.some(r=>r.status!=="cancelled"&&r.receiptNo?.trim().toLocaleUpperCase("en-US")===billNo))throw new LabFailure("STOCK_BILL_DUPLICATE",`Bill ${bill.invoiceNumber} รับเข้าแล้ว (มีใบรับเข้าเลขนี้อยู่) — ห้าม Import ซ้ำ`,undefined,409);
  setImportedBill(bill);setImportedLots(bill.lots.map(lot=>({lot,status:"pending",lineKey:null})));
  if(!receiptNo.trim())setReceiptNo(bill.invoiceNumber);
  if(!importLocationId)setImportLocationId(editor.locationId);
 }
 /** Saves the mapping, then re-matches still-unmatched LOTs against the approved codes. */
 async function rememberImported(lotKey:string,stockItemId:string):Promise<"approved"|"pending">{
  const entry=importedLots.find(e=>e.lot.key===lotKey);if(!entry||!vendorId)throw new LabFailure("STOCK_BILL_REMEMBER","ไม่สามารถบันทึกการจับคู่ได้",undefined,400);
  const result=await stockApi<{status:"approved"|"pending";receiving:ReceivingWorkspace}>("/api/stock/supplier-codes","POST",{vendorId,stockItemId,rdthCode:entry.lot.rdthCode,materialNo:entry.lot.materialNo,description:entry.lot.description});
  await reload();
  if(result.status==="approved"){const aliases=result.receiving.supplierCodes.filter(c=>c.vendorId===vendorId&&c.status==="approved");
   setImportedLots(c=>c.map(e=>e.status!=="pending"||e.lot.match.status==="matched"?e:{...e,lot:{...e.lot,match:matchSupplierBillRow(e.lot,result.receiving.items,aliases)}}));}
  return result.status;
 }
 function resetImport(){setImportedBill(null);setImportedLots([]);setEditingImportKey(null);}
 function clearImport(){setLines(c=>c.filter(l=>!l.importKey));if(importedBill&&receiptNo===importedBill.invoiceNumber)setReceiptNo("");resetImport();}
 /** One-tap receive of a LOT exactly as the Bill states (matched item, TOR-compliant, no invoice link). */
 function quickReceiveImported(lotKey:string){
  const entry=importedLots.find(e=>e.lot.key===lotKey&&e.status==="pending");
  if(!entry||entry.lot.match.status!=="matched"||invoice||!importLocationId)return;
  const itemId=entry.lot.match.itemId,it=data.items.find(i=>i.id===itemId);
  if(!it||(it.trackExpiry&&torExpiryCompliance(entry.lot.expiry,received)==="not_compliant"))return;
  const line:Line={...blankLine(),importKey:lotKey,expectedQty:entry.lot.quantity,stockItemId:it.id,locationId:importLocationId,lotNumber:it.trackLot?entry.lot.lot:"",expiryDate:it.trackExpiry?entry.lot.expiry:"",receivedQty:String(entry.lot.quantity)};
  setLines(c=>[...c,line]);markImported(lotKey,"received",line.key);
 }
 /** Fills the line editor from a Bill LOT; addLine() applies every usual check. */
 function openImported(lotKey:string){
  const entry=importedLots.find(e=>e.lot.key===lotKey&&e.status==="pending");if(!entry)return;
  setEditingImportKey(lotKey);setItemSearch("");
  setEditor({...blankLine(),locationId:importLocationId||editor.locationId,stockItemId:entry.lot.match.status==="matched"?entry.lot.match.itemId:"",lotNumber:entry.lot.lot,expiryDate:entry.lot.expiry,receivedQty:String(entry.lot.quantity)});
  document.getElementById("stock-rc-editor")?.scrollIntoView({behavior:"smooth",block:"start"});
 }
 function undoImported(lotKey:string){const entry=importedLots.find(e=>e.lot.key===lotKey);if(entry?.lineKey)setLines(c=>c.filter(l=>l.key!==entry.lineKey));markImported(lotKey,"pending",null);}
 function removeLine(key:string){const line=lines.find(l=>l.key===key);setLines(c=>c.filter(l=>l.key!==key));if(line?.importKey)markImported(line.importKey,"pending",null);}
 /** BM package scan: the box barcode fills Item / Lot / Expiry; the scan is kept with the line and teaches the barcode on confirm. */
 async function scanBox(code:string,symbology:string|null){
  try{const r=await stockApi<ScanResult>("/api/stock/scan","POST",{code,symbologyId:symbology});
   const it=r.itemId?data.items.find(i=>i.id===r.itemId):undefined;
   const lotNumber=r.parsed.lot??r.lot?.lotNumber??"",expiry=r.parsed.expiry??r.lot?.expiryDate??"";
   setEditor(e=>({...e,barcode:{raw:code,symbology,standard:r.parsed.standard as LineBarcode["standard"],gtin:r.parsed.gtin,lot:r.parsed.lot,expiry:r.parsed.expiry},
    ...(it?{stockItemId:it.id,locationId:it.locationIds[0]??e.locationId}:{}),lotNumber:lotNumber||e.lotNumber,expiryDate:expiry||e.expiryDate}));
   if(!it)failed(r.kind==="ambiguous"?"บาร์โค้ดนี้ตรงกับหลายรายการ — เลือก Item เอง":"อ่าน Barcode แล้ว — ยังไม่รู้จักสินค้านี้ เลือก Item เอง แล้วระบบจะจำบาร์โค้ดนี้หลังยืนยันรับ");
  }catch(e){failed(errorText(e));}
 }
 function pickItem(id:string){const it=data.items.find(i=>i.id===id);patch({stockItemId:id,...(editor.barcode?{}:{lotNumber:"",expiryDate:""}),locationId:it?.locationIds[0]??editor.locationId});}
 function pickInvoiceLine(id:string){const l=invoice?.lines.find(x=>x.id===id);patch({invoiceLineId:id||null,...(l?.stockItemId?{stockItemId:l.stockItemId,locationId:data.items.find(i=>i.id===l.stockItemId)?.locationIds[0]??editor.locationId}:{})});}
 async function submit(){
  if(!vendorId){failed("เลือก Vendor");return;}if(!lines.length){failed("ต้องมีรายการรับเข้าอย่างน้อย 1 รายการ");return;}
  if(pendingImportCount){failed("ต้องตรวจครบทุก LOT ก่อนกด “ยืนยันรับสินค้า”");return;}
  setBusy(true);let receiptId:string|null=null;
  try{
   const billNote=importedBill?supplierBillNote(importedBill):null;
   const created=await stockApi<{receiptId:string}>("/api/stock/receipts","POST",{vendorId,invoiceId:invoiceId||null,receiptNo:receiptNo||null,note:[billNote,note.trim()].filter(Boolean).join(" · ").slice(0,1000)||null,
    source:importedBill?"import":lines.some(l=>l.barcode)?"scan":"manual",
    lines:lines.map(l=>({barcode:l.barcode,invoiceLineId:l.invoiceLineId,stockItemId:l.stockItemId,lotNumber:l.lotNumber||null,expiryDate:l.expiryDate||null,locationId:l.locationId,receivedQty:Number(l.receivedQty),expectedQty:l.invoiceLineId?null:l.expectedQty,
     acceptanceReasonCode:l.acceptanceReasonCode,acceptanceReasonNote:l.acceptanceReasonNote||null}))});
   receiptId=created.receiptId;
   await stockApi(`/api/stock/receipts/${receiptId}/confirm`,"POST",{});
   setLines([]);setReceiptNo("");setNote("");resetImport();
   const fresh=await stockApi<ReceivingWorkspace>("/api/stock/receiving");await done("ยืนยันรับสินค้าและบันทึก stock แล้ว");
   const r=fresh.receipts.find(x=>x.id===receiptId);if(r)onConfirmed(r);
  }catch(e){
   if(receiptId){setLines([]);resetImport();await reload();failed(`${errorText(e,"ยืนยันรับสินค้าไม่สำเร็จ")} — ร่างใบรับเข้าถูกบันทึกไว้ด้านล่าง ยังไม่เขียน stock`);}
   else failed(errorText(e,"ยืนยันรับสินค้าไม่สำเร็จ"));
  }finally{setBusy(false);}
 }
 const vendor=data.vendors.find(v=>v.id===vendorId);
 return <section className="stock-form">
  <fieldset className="stock-panel"><legend>1. ผู้ขายและใบส่งของ</legend>
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-rc-vendor">Vendor</label><select id="stock-rc-vendor" value={vendorId} onChange={e=>{setVendorId(e.target.value);setInvoiceId("");setLines([]);resetImport();}}>
     <option value="">เลือก vendor จาก Vendor Registry</option>{data.vendors.filter(v=>v.isActive).map(v=><option key={v.id} value={v.id}>{v.code} · {v.name}</option>)}</select></div>
    <div className="field"><label htmlFor="stock-rc-invoice">ใบส่งของ (Expected)</label><select id="stock-rc-invoice" value={invoiceId} disabled={!vendorId} onChange={e=>{setInvoiceId(e.target.value);setLines([]);patch({invoiceLineId:null});}}>
     <option value="">ไม่ผูกใบส่งของ</option>{invoices.map(i=><option key={i.id} value={i.id}>{i.invoiceNo??"ยังไม่มีเลขที่"} · {displayBe(i.invoiceDate,"ไม่ระบุวันที่")}</option>)}</select>
     <p className="help">ไม่บังคับ — ใช้ติดตามรับบางส่วน</p></div>
    <div className="field"><label htmlFor="stock-rc-no">เลขที่ใบรับเข้า</label><input id="stock-rc-no" maxLength={100} value={receiptNo} onChange={e=>setReceiptNo(e.target.value)}/><p className="help">ไม่บังคับ</p></div>
    <div className="field"><span className="label">วันที่รับ</span><p className="stock-preview">{displayBe(received)}</p></div>
   </div>
   <SupplierBillUpload disabled={busy} vendorSelected={Boolean(vendorId)} imported={importedBill} onImport={importBill} onClear={clearImport}/>
  </fieldset>
  {importedLots.length>0&&<SupplierBillChecklist data={data} lots={importedLots} receivedDate={received} locationId={importLocationId} onLocationChange={setImportLocationId}
   quickReceiveBlocked={invoice?"ผูกใบส่งของอยู่ — แต่ละ LOT ต้องเลือกรายการในใบส่งของผ่าน “ตรวจ/แก้ไข”":null} disabled={busy} onQuickReceive={quickReceiveImported} onOpen={openImported}
   onNotReceived={key=>markImported(key,"not_received",null)} onUndo={undoImported} vendorId={vendorId} onRemember={rememberImported}/>}
  <fieldset id="stock-rc-editor" className="stock-panel" disabled={!vendorId}><legend>2. เพิ่มรายการด้วยตนเอง / กรอกจำนวน</legend>
   {editingImportKey&&<p className="notice">กำลังตรวจ LOT จาก Excel Bill — แก้ไขแล้วกด “เพิ่มรายการนี้” <button type="button" className="button secondary small" onClick={()=>{setEditingImportKey(null);setEditor({...blankLine(),locationId:editor.locationId});}}>ยกเลิก</button></p>}
   {!vendorId&&<p className="help">กรุณาเลือก Vendor ก่อนตรวจสอบ</p>}
   {invoice&&<div className="field"><label htmlFor="stock-rc-iline">รายการในใบส่งของ</label><select id="stock-rc-iline" value={editor.invoiceLineId??""} onChange={e=>pickInvoiceLine(e.target.value)}>
    <option value="">เลือกรายการ</option>{invoice.lines.filter(l=>l.closureState==="open").map(l=><option key={l.id} value={l.id}>#{l.lineNo} · {l.catalogNoText??l.descriptionText??"-"} · รับแล้ว {formatQuantity(l.receivedQty)} / expected {formatQuantity(l.expectedQty)}</option>)}</select></div>}
   <div className="field"><span className="label">สแกนบาร์โค้ดบนกล่อง</span><ScanBox onCode={(c,s)=>void scanBox(c,s)} placeholder="Scan barcode" clearAfterScan/>
    {editor.barcode&&<p className="help">ข้อมูลจาก Barcode: <span className="mono">{editor.barcode.gtin?`GTIN ${editor.barcode.gtin}`:editor.barcode.raw}</span>{editor.barcode.lot?` · LOT ${editor.barcode.lot}`:""}{editor.barcode.expiry?` · EXP ${displayBe(editor.barcode.expiry)}`:""} <button type="button" className="button secondary small" onClick={()=>patch({barcode:null})}>ล้างข้อมูล barcode</button></p>}</div>
   <div className="field"><label htmlFor="stock-rc-item">สินค้า / Item</label>
    <input id="stock-rc-item" type="search" value={itemSearch} onChange={e=>setItemSearch(e.target.value)} placeholder="ค้นหา item code, ชื่อ, Catalog / REF"/>
    <div className="stock-choices">{items.slice(0,12).map(i=><button key={i.id} type="button" className={"stock-choice"+(i.id===editor.stockItemId?" is-selected":"")} aria-pressed={i.id===editor.stockItemId} onClick={()=>pickItem(i.id)}>
     <strong>{i.itemCode} · {i.name}</strong><span className="help">{i.catalogNo?`REF ${i.catalogNo} · `:""}{i.unit}{i.vendorIds.includes(vendorId)?` · ${vendor?.code??""}`:""}</span></button>)}</div></div>
   {item&&<div className="form-grid">
    {item.trackLot&&<div className="field"><label htmlFor="stock-rc-lot">Lot number</label><input id="stock-rc-lot" maxLength={120} list="stock-rc-lots" value={editor.lotNumber} onChange={e=>{const v=e.target.value,m=item.lots.find(l=>l.lotNumber.toLowerCase()===v.trim().toLowerCase());patch({lotNumber:v,...(m&&item.trackExpiry?{expiryDate:m.expiryDate??""}:{})});}}/>
     <datalist id="stock-rc-lots">{item.lots.slice(0,20).map(l=><option key={l.id} value={l.lotNumber}/>)}</datalist></div>}
    {item.trackExpiry&&<div className="field"><label htmlFor="stock-rc-exp">Expiry date</label><ThaiDateInput id="stock-rc-exp" value={editor.expiryDate} onChange={v=>patch({expiryDate:v})}/>
     <p className="help"><TorBadge expiry={editor.expiryDate} received={received}/></p></div>}
    <div className="field"><label htmlFor="stock-rc-loc">Location</label><select id="stock-rc-loc" value={editor.locationId} onChange={e=>patch({locationId:e.target.value})}><option value="">เลือก location</option>{data.locations.map(l=><option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}</select></div>
    <div className="field"><label htmlFor="stock-rc-qty">จำนวนที่ได้รับจริง ({item.unit})</label><input id="stock-rc-qty" type="number" inputMode="decimal" min="0.001" step="0.001" value={editor.receivedQty} onChange={e=>patch({receivedQty:e.target.value})}/></div>
   </div>}
   {item&&tor==="not_compliant"&&<fieldset className="stock-exception"><legend>⚠ Expiry ไม่เป็นไปตามเงื่อนไข TOR</legend>
    <p className="help">เกณฑ์ TOR: &gt; 6 เดือน · หมดอายุ {displayBe(editor.expiryDate)} · เหลือ {remainingShelfLife(editor.expiryDate,received)} วัน</p>
    <span className="label">เหตุผลที่ยอมรับสินค้า *</span>
    <div className="stock-chipset" role="radiogroup" aria-label="เหตุผลที่ยอมรับสินค้า">{ACCEPTANCE_REASON_CODES.map(c=><label key={c} className={"stock-chip-option"+(editor.acceptanceReasonCode===c?" is-selected":"")}>
     <input type="radio" name="stock-rc-reason" checked={editor.acceptanceReasonCode===c} onChange={()=>patch({acceptanceReasonCode:c})}/><span>{ACCEPTANCE_REASON_LABELS[c]}</span></label>)}</div>
    {editor.acceptanceReasonCode==="other"&&<div className="field"><label htmlFor="stock-rc-reason-note">ระบุเหตุผลอื่น</label><input id="stock-rc-reason-note" maxLength={1000} value={editor.acceptanceReasonNote} onChange={e=>patch({acceptanceReasonNote:e.target.value})}/></div>}
   </fieldset>}
   <div className="row"><button type="button" className="button secondary" onClick={addLine} disabled={!item}>เพิ่มรายการนี้</button></div>
  </fieldset>
  <fieldset className="stock-panel" disabled={!vendorId}><legend>3. ตรวจสอบก่อนยืนยัน</legend>
   {!lines.length?<p className="help">ยังไม่มีรายการ — เพิ่มจากขั้นตอนที่ 2</p>:<div className="table-scroll"><table className="data-table"><thead><tr><th>#</th><th>Item</th><th>Lot</th><th>Exp</th><th>TOR</th><th>Location</th><th className="num">รับจริง</th><th/></tr></thead>
    <tbody>{lines.map((l,i)=>{const it=data.items.find(x=>x.id===l.stockItemId),loc=data.locations.find(x=>x.id===l.locationId);return <tr key={l.key}><td>{i+1}</td><td>{it?.itemCode} · {it?.name}</td><td className="mono">{it?.trackLot?l.lotNumber:"NO-LOT"}</td>
     <td>{l.expiryDate?displayBe(l.expiryDate):"-"}</td><td>{l.expiryDate?<TorBadge expiry={l.expiryDate} received={received}/>:"ไม่ประเมิน TOR"}{l.acceptanceReasonCode&&<span className="help stock-sub">{ACCEPTANCE_REASON_LABELS[l.acceptanceReasonCode]}</span>}</td>
     <td>{loc?.code}</td><td className="num">{l.receivedQty} {it?.unit}</td><td><button type="button" className="button secondary small" onClick={()=>removeLine(l.key)}>ลบ</button></td></tr>;})}</tbody></table></div>}
   <div className="field"><label htmlFor="stock-rc-note">หมายเหตุ</label><input id="stock-rc-note" maxLength={1000} value={note} onChange={e=>setNote(e.target.value)}/></div>
   <p className="help">ระบบจะตรวจ lot, expiry และ TOR ซ้ำในฐานข้อมูลก่อนบันทึกเข้า stock</p>
   {pendingImportCount>0&&<p className="help">ต้องตรวจครบทุก LOT ก่อนกด “ยืนยันรับสินค้า”</p>}
   <div className="row stock-inline-actions"><button type="button" className="button" disabled={busy||!lines.length||pendingImportCount>0} onClick={()=>void submit()}>{busy?"กำลังบันทึก…":"ยืนยันรับสินค้า"}</button></div>
  </fieldset>
 </section>;
}

function DraftList({data,canWrite,done,failed,onConfirmed,reload}:{data:ReceivingWorkspace;canWrite:boolean;done:Saved;failed:Failed;onConfirmed:(id:string,d:ReceivingWorkspace)=>void;reload:()=>Promise<void>}){
 const [busy,setBusy]=useState(false);
 async function act(id:string,kind:"confirm"|"cancel"){
  setBusy(true);
  try{if(kind==="confirm"){await stockApi(`/api/stock/receipts/${id}/confirm`,"POST",{});const fresh=await stockApi<ReceivingWorkspace>("/api/stock/receiving");await done("ยืนยันรับสินค้าและบันทึก stock แล้ว");onConfirmed(id,fresh);}
   else{await stockApi(`/api/stock/receipts/${id}`,"DELETE");await done("ยกเลิกร่างใบรับเข้าแล้ว");}}
  catch(e){failed(errorText(e,kind==="confirm"?"ยืนยันรับสินค้าไม่สำเร็จ":"ยกเลิกร่างไม่สำเร็จ"));await reload();}finally{setBusy(false);}
 }
 return <section className="stock-panel"><h3>ร่างใบรับเข้า (ยังไม่บันทึก stock)</h3>
  <ul className="stock-plain-list">{data.receipts.filter(r=>r.status==="draft").map(r=>{const v=data.vendors.find(x=>x.id===r.vendorId);return <li key={r.id}>
   <span>{r.receiptNo??r.id.slice(0,8)} · {v?.name??"-"} · {displayBe(r.receivedDate)} · {r.lines.length} รายการ</span>
   {canWrite&&<span className="row"><button type="button" className="button small" disabled={busy} onClick={()=>void act(r.id,"confirm")}>ยืนยันรับสินค้า</button><button type="button" className="button secondary small" disabled={busy} onClick={()=>void act(r.id,"cancel")}>ยกเลิก</button></span>}</li>;})}</ul>
 </section>;
}

type DraftInvoiceLine={key:string;stockItemId:string;catalogNoText:string;descriptionText:string;expectedQty:string};
function Invoices({data,canWrite,done,failed}:{data:ReceivingWorkspace;canWrite:boolean;done:Saved;failed:Failed}){
 const [vendorId,setVendorId]=useState(""),[invoiceNo,setInvoiceNo]=useState(""),[invoiceDate,setInvoiceDate]=useState(""),[busy,setBusy]=useState(false);
 const newLine=():DraftInvoiceLine=>({key:crypto.randomUUID(),stockItemId:"",catalogNoText:"",descriptionText:"",expectedQty:""});
 const [lines,setLines]=useState<DraftInvoiceLine[]>([newLine()]);
 const [showClosed,setShowClosed]=useState(false);
 const patch=(i:number,p:Partial<DraftInvoiceLine>)=>setLines(l=>l.map((x,j)=>j===i?{...x,...p}:x));
 async function create(){
  setBusy(true);
  try{await stockApi("/api/stock/invoices","POST",{vendorId,invoiceNo:invoiceNo||null,invoiceDate:invoiceDate||null,lines:lines.map(l=>({stockItemId:l.stockItemId||null,catalogNoText:l.catalogNoText||null,descriptionText:l.descriptionText||null,expectedQty:Number(l.expectedQty)}))});
   setInvoiceNo("");setInvoiceDate("");setLines([newLine()]);await done("สร้างใบส่งของและรายการคาดหมายแล้ว");}
  catch(e){failed(errorText(e,"สร้างใบส่งของไม่สำเร็จ"));}finally{setBusy(false);}
 }
 async function closeShort(inv:Invoice){
  const reason=window.prompt("ปิดแบบรับไม่ครบ — เหตุผล (รายการที่ค้างจะเปิดเป็นปัญหาผู้ขาย จำนวนส่งมอบไม่ครบ)");if(!reason?.trim())return;
  try{await stockApi(`/api/stock/invoices/${inv.id}/close-short`,"POST",{reason});await done("ปิดใบส่งของแบบรับไม่ครบแล้ว");}catch(e){failed(errorText(e,"ปิดใบส่งของไม่สำเร็จ"));}
 }
 async function cancel(inv:Invoice){if(!window.confirm("ยกเลิกใบส่งของนี้?"))return;try{await stockApi(`/api/stock/invoices/${inv.id}`,"DELETE");await done("ยกเลิกใบส่งของแล้ว");}catch(e){failed(errorText(e));}}
 async function expected(lineId:string,value:string){try{await stockApi(`/api/stock/invoice-lines/${lineId}`,"PATCH",{expectedQty:Number(value)});await done("แก้ไข expected qty แล้ว");}catch(e){failed(errorText(e,"แก้ไข expected qty ไม่สำเร็จ"));}}
 const list=data.invoices.filter(i=>showClosed||i.status==="open"||i.status==="draft");
 return <section className="stock-panel"><h3>ใบส่งของและ Expected vs Received</h3>
  {canWrite&&<details className="stock-details"><summary>สร้างใบส่งของ</summary>
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-inv-vendor">Vendor</label><select id="stock-inv-vendor" value={vendorId} onChange={e=>setVendorId(e.target.value)}><option value="">เลือก vendor</option>{data.vendors.filter(v=>v.isActive).map(v=><option key={v.id} value={v.id}>{v.code} · {v.name}</option>)}</select></div>
    <div className="field"><label htmlFor="stock-inv-no">เลขที่ใบส่งของ</label><input id="stock-inv-no" maxLength={100} value={invoiceNo} onChange={e=>setInvoiceNo(e.target.value)}/></div>
    <div className="field"><label htmlFor="stock-inv-date">วันที่ใบส่งของ</label><ThaiDateInput id="stock-inv-date" value={invoiceDate} onChange={setInvoiceDate}/></div>
   </div>
   {lines.map((l,i)=><div key={l.key} className="form-grid stock-invoice-line">
    <div className="field"><label htmlFor={`stock-inv-item-${i}`}>Item</label><select id={`stock-inv-item-${i}`} value={l.stockItemId} onChange={e=>{const it=data.items.find(x=>x.id===e.target.value);patch(i,{stockItemId:e.target.value,catalogNoText:it?.catalogNo??l.catalogNoText,descriptionText:it?.name??l.descriptionText});}}>
     <option value="">ไม่ระบุ</option>{data.items.map(it=><option key={it.id} value={it.id}>{it.itemCode} · {it.name}</option>)}</select></div>
    <div className="field"><label htmlFor={`stock-inv-ref-${i}`}>Catalog / REF</label><input id={`stock-inv-ref-${i}`} maxLength={120} value={l.catalogNoText} onChange={e=>patch(i,{catalogNoText:e.target.value})}/></div>
    <div className="field"><label htmlFor={`stock-inv-desc-${i}`}>รายละเอียด</label><input id={`stock-inv-desc-${i}`} maxLength={300} value={l.descriptionText} onChange={e=>patch(i,{descriptionText:e.target.value})}/></div>
    <div className="field"><label htmlFor={`stock-inv-qty-${i}`}>Expected qty</label><input id={`stock-inv-qty-${i}`} type="number" min="0.001" step="0.001" value={l.expectedQty} onChange={e=>patch(i,{expectedQty:e.target.value})}/></div>
   </div>)}
   <div className="row stock-inline-actions"><button type="button" className="button secondary small" onClick={()=>setLines(l=>[...l,newLine()])}>เพิ่มรายการ</button>
    <button type="button" className="button" disabled={busy||!vendorId||lines.some(l=>!(Number(l.expectedQty)>0))} onClick={()=>void create()}>สร้างใบส่งของ</button></div>
  </details>}
  <label className="stock-chip"><input type="checkbox" checked={showClosed} onChange={e=>setShowClosed(e.target.checked)}/> แสดงใบส่งของที่ปิด/ยกเลิกแล้ว</label>
  {!list.length?<p className="help">ยังไม่มีใบส่งของ</p>:list.map(inv=>{const v=data.vendors.find(x=>x.id===inv.vendorId);return <article key={inv.id} className="stock-invoice">
   <div className="row stock-invoice-head"><div><strong>{inv.invoiceNo??"ยังไม่มีเลขที่"} · {v?.name??"ไม่พบ vendor"}</strong><p className="help">{displayBe(inv.invoiceDate,"ไม่ระบุวันที่")} · {inv.lines.length} lines</p></div>
    <div className="row">{inv.closedShortAt&&<span className="badge warning">ปิดแบบรับไม่ครบ</span>}<span className={"badge "+(inv.status==="closed"?"success":inv.status==="cancelled"?"neutral":"warning")}>{INVOICE_STATUS_LABELS[inv.status]}</span>
     {canWrite&&inv.status==="open"&&<button type="button" className="button secondary small" onClick={()=>void closeShort(inv)}>ปิดแบบรับไม่ครบ</button>}
     {canWrite&&inv.status==="open"&&!data.receipts.some(r=>r.invoiceId===inv.id&&r.status!=="cancelled")&&<button type="button" className="button secondary small" onClick={()=>void cancel(inv)}>ยกเลิก</button>}</div></div>
   <ul className="stock-plain-list">{inv.lines.map(l=><li key={l.id}><span>{l.catalogNoText??"ไม่มี Catalog / REF"} · {l.descriptionText??"ไม่มีรายละเอียด"}<span className="help stock-sub">received {formatQuantity(l.receivedQty)} / expected {formatQuantity(l.expectedQty)}</span></span>
    <span className="row">{canWrite&&inv.status==="open"&&l.receivedQty===0&&<input aria-label={`Expected qty ${l.lineNo}`} className="stock-qty-input" type="number" min="0.001" step="0.001" defaultValue={l.expectedQty} onBlur={e=>{if(Number(e.currentTarget.value)!==l.expectedQty)void expected(l.id,e.currentTarget.value);}}/>}
     <span className={"badge "+(l.closureState==="complete"?"success":l.closureState==="open"?"warning":"neutral")}>{CLOSURE_STATE_LABELS[l.closureState]}</span></span></li>)}</ul>
   {inv.closedShortReason&&<p className="help">เหตุผลที่ปิดแบบรับไม่ครบ: {inv.closedShortReason}</p>}
  </article>;})}
 </section>;
}

function RecentReceipts({data,canWrite,onRevise}:{data:ReceivingWorkspace;canWrite:boolean;onRevise:(r:Receipt)=>void}){
 const list=data.receipts.filter(r=>r.status==="confirmed").slice(0,30);
 return <section className="stock-panel"><h3>ใบรับเข้าล่าสุดและผลตรวจรับ</h3>
  {!list.length?<p className="help">ยังไม่มีการรับสินค้า</p>:<div className="table-scroll"><table className="data-table"><thead><tr><th>เลขเหตุการณ์</th><th>วันที่รับ</th><th>ผู้ขาย</th><th>ใบส่งของ</th><th className="num">รายการ</th><th>ผลตรวจรับ</th><th/></tr></thead>
   <tbody>{list.map(r=>{const v=data.vendors.find(x=>x.id===r.vendorId),inv=data.invoices.find(i=>i.id===r.invoiceId),a=r.assessment;return <tr key={r.id}>
    <td className="mono">{r.eventNumber??"-"}{r.receiptNo&&<span className="help stock-sub">{r.receiptNo}</span>}</td><td>{displayBe(r.receivedDate)}</td><td>{v?.name??"-"}</td><td>{inv?.invoiceNo??"-"}</td><td className="num">{r.lines.length}</td>
    <td>{!a||a.status==="pending"?<span className="badge warning">รอประเมิน</span>:a.acceptanceDecision==="accepted"?<span className="badge success">รับสินค้า</span>:<span className="badge warning">รับสินค้าแบบมีเงื่อนไข</span>}
     {a?.revisionCount?<span className="help stock-sub">แก้ไข {a.revisionCount} ครั้ง</span>:null}</td>
    <td>{canWrite&&a&&<button type="button" className="button secondary small" onClick={()=>onRevise(r)}>{a.status==="pending"?"ประเมิน":"แก้ไขผลตรวจรับ"}</button>}</td></tr>;})}</tbody></table></div>}
 </section>;
}
