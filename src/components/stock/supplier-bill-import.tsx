"use client";
import {useState} from "react";
import type {ReceivingWorkspace} from "../../../packages/stock/receiving";
import type {SupplierItemCode} from "../../../packages/stock/supplier-codes";
import {normalizeSupplierCode,type SupplierBillImport,type SupplierBillLot} from "../../../packages/stock/supplier-bill";
import {torExpiryCompliance} from "../../../packages/stock/vendor-vocab";
import {displayBe} from "../../../packages/domain/thai-date";
import {stockApi,errorText} from "./stock-api";

// Port of Stock-BM components/receiving/supplier-bill-import.tsx and supplier-codes-panel.tsx (labels kept). Owner 2026-12-01:
// LAB_STAFF does what BM's Admin did, so a remembered code is used at once and LAB_STAFF can approve / reject / revoke.
export type ImportedLotState={lot:SupplierBillLot;status:"pending"|"received"|"not_received";lineKey:string|null};

/** File picker for the supplier Bill (.xlsx), same file format as CHEM-IMMUNO-QMS. */
export function SupplierBillUpload({disabled,vendorSelected,imported,onImport,onClear}:{disabled:boolean;vendorSelected:boolean;imported:SupplierBillImport|null;onImport:(file:File)=>Promise<void>;onClear:()=>void}){
 const [file,setFile]=useState<File|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[inputKey,setInputKey]=useState(0);
 async function run(){
  if(!vendorSelected){setError("กรุณาเลือก Vendor ก่อน");return;}
  if(!file){setError("กรุณาเลือกไฟล์ Bill (.xlsx) ของผู้ขาย");return;}
  setBusy(true);setError(null);
  try{await onImport(file);setFile(null);setInputKey(k=>k+1);}catch(e){setError(errorText(e,"ตรวจสอบไฟล์ไม่สำเร็จ กรุณาลองใหม่"));}finally{setBusy(false);}
 }
 return <div className="stock-bill-upload">
  <p><strong>รับเข้าจาก Excel ผู้ขาย (ไม่ต้องสแกน)</strong></p>
  <p className="help">ไฟล์ Bill (.xlsx) คอลัมน์ Bill No., Bill Date, Customer PO, RDTH Code, Material No., Description, Lot, Exp. Date, Qty · จับคู่สินค้าจาก REF/Catalog ใน Item Master · ยังไม่เพิ่ม stock จนกว่าจะยืนยัน</p>
  {imported?<div className="row stock-invoice-head"><p>นำเข้า <strong>Bill {imported.invoiceNumber}</strong> · {displayBe(imported.invoiceDate)}{imported.poNumber?` · PO ${imported.poNumber}`:""} · {imported.rowCount} แถว → {imported.lots.length} LOT <span className="help">({imported.fileName})</span></p>
   <button type="button" className="button secondary small" disabled={disabled} onClick={onClear}>ล้างไฟล์ที่นำเข้า</button></div>
  :<div className="row"><input key={inputKey} type="file" aria-label="ไฟล์ Bill ของผู้ขาย" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={disabled||busy} onChange={e=>{setFile(e.target.files?.[0]??null);setError(null);}}/>
   <button type="button" className="button" disabled={disabled||busy||!file||!vendorSelected} onClick={()=>void run()}>{busy?"กำลังตรวจสอบ…":"Import ไฟล์"}</button></div>}
  <div className="row">{!vendorSelected&&!imported&&<p className="help">เลือก Vendor ด้านบนก่อน Import</p>}
   <a className="help" href="/api/stock/receiving/supplier-bill/template" download>ดาวน์โหลดไฟล์ตัวอย่าง (.xlsx)</a></div>
  {error&&<p className="notice" role="alert">{error}</p>}
 </div>;
}

/** Per-LOT checklist: every LOT from the file must be received or marked not received before review. */
export function SupplierBillChecklist({data,lots,receivedDate,locationId,onLocationChange,quickReceiveBlocked,disabled,onQuickReceive,onOpen,onNotReceived,onUndo,vendorId,onRemember}:{
 data:ReceivingWorkspace;lots:ImportedLotState[];receivedDate:string;locationId:string;onLocationChange:(id:string)=>void;quickReceiveBlocked:string|null;disabled:boolean;
 onQuickReceive:(key:string)=>void;onOpen:(key:string)=>void;onNotReceived:(key:string)=>void;onUndo:(key:string)=>void;vendorId:string;onRemember:(key:string,stockItemId:string)=>Promise<"approved"|"pending">}){
 const [remembering,setRemembering]=useState<string|null>(null),[picked,setPicked]=useState(""),[search,setSearch]=useState(""),[rememberBusy,setRememberBusy]=useState(false),[rememberError,setRememberError]=useState<string|null>(null);
 function awaitingApproval(lot:SupplierBillLot){
  const rdth=normalizeSupplierCode(lot.rdthCode),material=normalizeSupplierCode(lot.materialNo);
  return data.supplierCodes.some(c=>c.vendorId===vendorId&&c.status==="pending"&&((c.codeKind==="rdth"&&c.codeNormalized===rdth)||(c.codeKind==="material"&&c.codeNormalized===material)));
 }
 async function remember(key:string){
  if(!picked)return;setRememberBusy(true);setRememberError(null);
  try{await onRemember(key,picked);setRemembering(null);setPicked("");}catch(e){setRememberError(errorText(e,"บันทึกการจับคู่ไม่สำเร็จ"));}finally{setRememberBusy(false);}
 }
 const pending=lots.filter(l=>l.status==="pending").length;
 const found=data.items.filter(i=>{const t=search.trim().toLowerCase();return !t||`${i.itemCode} ${i.name} ${i.catalogNo??""}`.toLowerCase().includes(t);}).slice(0,12);
 return <section className="stock-panel stock-bill-checklist">
  <div className="row stock-invoice-head"><div><h3>ตรวจรับตาม Excel Bill · {lots.length} LOT</h3><p className="help">ตรวจนับของจริงทีละ LOT: กด “รับตามไฟล์” เมื่อจำนวนตรง หรือ “ตรวจ/แก้ไข” เพื่อแก้จำนวน / เลือกสินค้า</p></div>
   <span className={"badge "+(pending?"warning":"success")}>{pending?`รอตรวจ ${pending}`:"ตรวจครบแล้ว"}</span></div>
  <div className="field"><label htmlFor="stock-bill-loc">Location สำหรับ “รับตามไฟล์”</label><select id="stock-bill-loc" value={locationId} disabled={disabled} onChange={e=>onLocationChange(e.target.value)}>
   <option value="">เลือก location</option>{data.locations.map(l=><option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}</select></div>
  {quickReceiveBlocked&&<p className="help">{quickReceiveBlocked}</p>}
  <ul className="stock-issue-list">{lots.map(entry=>{
   const {lot}=entry,matchedId=lot.match.status==="matched"?lot.match.itemId:null,item=matchedId?data.items.find(i=>i.id===matchedId)??null:null;
   const compliance=torExpiryCompliance(lot.expiry,receivedDate);
   const quickReason=quickReceiveBlocked??(!item?"ต้องเลือกสินค้า":item.trackExpiry&&compliance==="not_compliant"?"ไม่ผ่าน TOR — ต้องระบุเหตุผล":!locationId?"เลือก location ก่อน":null);
   const done=entry.status!=="pending";
   return <li key={lot.key} className={"stock-bill-lot is-"+entry.status}>
    <div className="row stock-invoice-head"><div>
     <p className={entry.status==="not_received"?"stock-struck":""}><strong>{item?`${item.catalogNo?`REF ${item.catalogNo} · `:""}${item.name}`:lot.description}</strong></p>
     <p className="help">Excel แถว {lot.excelRows.join(", ")} · RDTH <span className="mono">{lot.rdthCode}</span> · Material <span className="mono">{lot.materialNo}</span></p>
     <p className="help">Lot <span className="mono">{lot.lot}</span> · Exp <span className="mono">{displayBe(lot.expiry)}</span> · ตามไฟล์ <strong>{lot.quantity}</strong>{item?` ${item.unit}`:""}</p>
     {lot.match.status==="missing"&&<p className="stock-warn-text">{awaitingApproval(lot)?"การจับคู่รหัสนี้รอ Admin อนุมัติ — รอบนี้เลือกสินค้าเองผ่าน “ตรวจ/แก้ไข”":"ไม่พบ REF/Material นี้ใน Item Master — “จับคู่และจำไว้” หรือเลือกเองผ่าน “ตรวจ/แก้ไข”"}</p>}
     {lot.match.status==="matched"&&lot.match.via!=="rdth"&&<p className="help">จับคู่จาก Material No.</p>}
     {lot.match.status==="conflict"&&<p className="stock-danger-text">รหัสชี้ไปหลายสินค้าใน Item Master — กด “ตรวจ/แก้ไข” แล้วเลือกเอง</p>}
     {compliance==="not_compliant"&&!done&&<p className="stock-warn-text">⚠ อายุคงเหลือไม่ผ่านเกณฑ์ TOR</p>}
    </div>{entry.status==="received"?<span className="badge success">รับแล้ว</span>:entry.status==="not_received"?<span className="badge neutral">ไม่ได้รับ</span>:null}</div>
    <div className="row stock-inline-actions">{done?<button type="button" className="button secondary small" disabled={disabled} onClick={()=>onUndo(lot.key)}>ย้อนกลับ</button>:<>
     <button type="button" className="button small" disabled={disabled||Boolean(quickReason)} title={quickReason??undefined} onClick={()=>onQuickReceive(lot.key)}>รับตามไฟล์ ({lot.quantity})</button>
     <button type="button" className="button secondary small" disabled={disabled} onClick={()=>onOpen(lot.key)}>ตรวจ/แก้ไข</button>
     {lot.match.status==="missing"&&!awaitingApproval(lot)&&<button type="button" className="button secondary small" disabled={disabled} onClick={()=>{setRemembering(remembering===lot.key?null:lot.key);setPicked("");setSearch("");setRememberError(null);}}>จับคู่และจำไว้</button>}
     <button type="button" className="button secondary small" disabled={disabled} onClick={()=>onNotReceived(lot.key)}>ไม่ได้รับ</button></>}</div>
    {remembering===lot.key&&!done&&<div className="stock-bill-remember">
     <p className="help">เลือกสินค้าใน Item Master ที่ตรงกับ RDTH <span className="mono">{lot.rdthCode}</span> / Material <span className="mono">{lot.materialNo}</span> ของ Vendor นี้ — ใช้ได้ทันที</p>
     <input type="search" aria-label="ค้นหาสินค้าเพื่อจับคู่" value={search} onChange={e=>setSearch(e.target.value)} placeholder="ค้นหา item code, ชื่อ, Catalog / REF"/>
     <div className="stock-choices">{found.map(i=><button key={i.id} type="button" className={"stock-choice"+(i.id===picked?" is-selected":"")} aria-pressed={i.id===picked} disabled={rememberBusy} onClick={()=>setPicked(i.id)}>
      <strong>{i.itemCode} · {i.name}</strong><span className="help">{i.catalogNo?`REF ${i.catalogNo} · `:""}{i.unit}</span></button>)}</div>
     {rememberError&&<p className="notice" role="alert">{rememberError}</p>}
     <div className="row"><button type="button" className="button small" disabled={rememberBusy||!picked} onClick={()=>void remember(lot.key)}>{rememberBusy?"กำลังบันทึก…":"บันทึกการจับคู่"}</button>
      <button type="button" className="button secondary small" disabled={rememberBusy} onClick={()=>setRemembering(null)}>ยกเลิก</button></div>
    </div>}
   </li>;})}</ul>
  {pending>0&&<p className="help">ต้องตรวจครบทุก LOT ก่อนกด “ยืนยันรับสินค้า”</p>}
 </section>;
}

/** Remembered supplier Bill codes (RDTH Code / Material No. -> item), per vendor (BM supplier-codes-panel). */
export function SupplierCodesPanel({data,canWrite,onSaved,onError}:{data:ReceivingWorkspace;canWrite:boolean;onSaved:(data:ReceivingWorkspace,text:string)=>void;onError:(text:string)=>void}){
 const [busyId,setBusyId]=useState<string|null>(null);
 const pending=data.supplierCodes.filter(c=>c.status==="pending"),approved=data.supplierCodes.filter(c=>c.status==="approved");
 async function review(code:SupplierItemCode,action:"approve"|"reject"|"revoke"){
  if(action==="revoke"&&!window.confirm(`ยกเลิกการจับคู่ ${code.codeRaw}?`))return;
  setBusyId(code.id);
  try{const r=await stockApi<{receiving:ReceivingWorkspace}>(`/api/stock/supplier-codes/${code.id}`,"PATCH",{action});
   onSaved(r.receiving,action==="approve"?"อนุมัติการจับคู่รหัสแล้ว":action==="reject"?"ไม่อนุมัติการจับคู่รหัสแล้ว":"ยกเลิกการจับคู่รหัสแล้ว");}
  catch(e){onError(errorText(e,"บันทึกไม่สำเร็จ"));}finally{setBusyId(null);}
 }
 function row(code:SupplierItemCode){
  const vendor=data.vendors.find(v=>v.id===code.vendorId),item=data.items.find(i=>i.id===code.stockItemId),busy=busyId===code.id;
  return <li key={code.id}><span><strong className="mono">{code.codeRaw}</strong> <span className="help">({code.codeKind==="rdth"?"RDTH Code":"Material No."})</span> → {item?`${item.catalogNo?`REF ${item.catalogNo} · `:""}${item.name}`:"สินค้าที่ปิดใช้งานแล้ว"}
   <span className="help stock-sub">{vendor?`${vendor.code} · ${vendor.name}`:code.vendorId}{code.descriptionText?` · ตาม Bill: ${code.descriptionText}`:""}</span>
   <span className="help stock-sub">ขอโดย {code.requestedByName??"-"} · {displayBe(code.requestedAt.slice(0,10))}{code.status==="approved"&&code.reviewedByName?` · อนุมัติโดย ${code.reviewedByName}`:""}</span></span>
   {canWrite?<span className="row">{code.status==="pending"?<>
    <button type="button" className="button small" disabled={busy} onClick={()=>void review(code,"approve")}>อนุมัติ</button>
    <button type="button" className="button secondary small" disabled={busy} onClick={()=>void review(code,"reject")}>ไม่อนุมัติ</button></>
    :<button type="button" className="button secondary small" disabled={busy} onClick={()=>void review(code,"revoke")}>ยกเลิกการจับคู่</button>}</span>
   :<span className={"badge "+(code.status==="approved"?"success":"warning")}>{code.status==="approved"?"ใช้งาน":"รออนุมัติ"}</span>}</li>;
 }
 return <section className="stock-panel"><h3>รหัสผู้ขาย (Supplier Bill)</h3>
  <p className="help">รหัสจาก Excel Bill ที่จับคู่กับ Item Master ไว้ — ระบบใช้เฉพาะรายการที่อนุมัติแล้วในการจับคู่อัตโนมัติ และแยกตาม Vendor</p>
  {pending.length>0&&<><h4>รออนุมัติ · {pending.length}</h4><ul className="stock-plain-list">{pending.map(row)}</ul></>}
  <h4>ใช้งานอยู่ · {approved.length}</h4>
  {approved.length?<ul className="stock-plain-list">{approved.map(row)}</ul>:<p className="help">ยังไม่มีรหัสที่จำไว้</p>}
 </section>;
}
