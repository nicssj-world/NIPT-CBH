"use client";
import {useState} from "react";
import {formatQuantity,type StockItem,type StockLocation,type StockWorkspace} from "../../../packages/stock/rules";
import {stockApi,errorText} from "./stock-api";
import {StockPhotoGallery} from "./stock-photos";

// Port of the stock parts of Stock-BM components/admin-view.tsx (categories, locations, items; labels kept). Owner 2026-12-01:
// LAB_STAFF edits master data. NIPT adds photos to items (several, one main) and to locations.
type Saved=(text:string)=>Promise<void>;
type Failed=(text:string)=>void;

export function MasterDataView({data,canWrite,saved,failed}:{data:StockWorkspace;canWrite:boolean;saved:Saved;failed:Failed}){
 const [tab,setTab]=useState<"items"|"locations"|"categories">("items");
 return <div className="stock-view">
  <header className="stock-head"><div><p className="stock-eyebrow">Master data</p><h2>ข้อมูลหลัก / Admin</h2><p className="page-meta">Category, location และ item ของคลัง</p></div></header>
  <div className="tabs" role="tablist" aria-label="ข้อมูลหลัก">{([["items","Items"],["locations","Locations"],["categories","Categories"]] as const).map(([k,l])=><button key={k} type="button" role="tab" className="tab" aria-selected={tab===k} onClick={()=>setTab(k)}>{l}</button>)}</div>
  {tab==="categories"&&<Categories data={data} canWrite={canWrite} saved={saved} failed={failed}/>}
  {tab==="locations"&&<Locations data={data} canWrite={canWrite} saved={saved} failed={failed}/>}
  {tab==="items"&&<Items data={data} canWrite={canWrite} saved={saved} failed={failed}/>}
 </div>;
}

function Categories({data,canWrite,saved,failed}:{data:StockWorkspace;canWrite:boolean;saved:Saved;failed:Failed}){
 const [name,setName]=useState(""),[busy,setBusy]=useState(false);
 const run=async(fn:()=>Promise<unknown>,ok:string,fail:string)=>{setBusy(true);try{await fn();await saved(ok);}catch(e){failed(errorText(e,fail));}finally{setBusy(false);}};
 return <section className="stock-section">
  {canWrite&&<form className="row stock-inline-form" onSubmit={e=>{e.preventDefault();if(name.trim())void run(async()=>{await stockApi("/api/stock/categories","POST",{name});setName("");},"เพิ่ม category แล้ว","บันทึกไม่สำเร็จ");}}>
   <div className="field"><label htmlFor="stock-cat-name">ชื่อ / Name</label><input id="stock-cat-name" required maxLength={120} value={name} onChange={e=>setName(e.target.value)} placeholder="Reagent, Consumable"/></div>
   <button className="button" disabled={busy}>เพิ่ม / Add</button>
  </form>}
  <div className="table-scroll"><table className="data-table"><thead><tr><th>ชื่อ / Name</th><th>Status</th>{canWrite&&<th/>}</tr></thead>
   <tbody>{data.categories.map(c=><tr key={c.id}><td>{c.name}</td><td>{c.isActive?<span className="badge success">Active</span>:<span className="badge neutral">Inactive</span>}</td>
    {canWrite&&<td className="row">
     <button type="button" className="button secondary small" disabled={busy} onClick={()=>{const next=window.prompt("ชื่อ / Name",c.name);if(next?.trim()&&next!==c.name)void run(()=>stockApi(`/api/stock/categories/${c.id}`,"PATCH",{name:next}),"อัปเดต category แล้ว","อัปเดตไม่สำเร็จ");}}>แก้ไข</button>
     <button type="button" className="button secondary small" disabled={busy} onClick={()=>void run(()=>stockApi(`/api/stock/categories/${c.id}`,"PATCH",{isActive:!c.isActive}),"อัปเดต category แล้ว","อัปเดตไม่สำเร็จ")}>{c.isActive?"ปิดใช้งาน":"เปิดใช้งาน"}</button>
     <button type="button" className="button secondary small" disabled={busy} onClick={()=>{if(window.confirm(`ลบ category ${c.name}?`))void run(()=>stockApi(`/api/stock/categories/${c.id}`,"DELETE"),"ลบ category แล้ว","ลบไม่สำเร็จ");}}>ลบ</button>
    </td>}</tr>)}</tbody></table></div>
 </section>;
}

function Locations({data,canWrite,saved,failed}:{data:StockWorkspace;canWrite:boolean;saved:Saved;failed:Failed}){
 const empty={code:"",name:"",storageCondition:""};
 const [form,setForm]=useState(empty),[editing,setEditing]=useState<StockLocation|null>(null),[photos,setPhotos]=useState<string|null>(null),[busy,setBusy]=useState(false);
 const run=async(fn:()=>Promise<unknown>,ok:string,fail:string)=>{setBusy(true);try{await fn();await saved(ok);}catch(e){failed(errorText(e,fail));}finally{setBusy(false);}};
 async function submit(e:React.FormEvent){
  e.preventDefault();
  const body={code:form.code,name:form.name,storageCondition:form.storageCondition||null};
  await run(async()=>{if(editing)await stockApi(`/api/stock/locations/${editing.id}`,"PATCH",body);else await stockApi("/api/stock/locations","POST",body);setForm(empty);setEditing(null);},editing?"อัปเดต location แล้ว":"เพิ่ม location แล้ว",editing?"อัปเดตไม่สำเร็จ":"บันทึกไม่สำเร็จ");
 }
 return <section className="stock-section">
  {canWrite&&<form className="stock-inline-form form-grid" onSubmit={submit}>
   <div className="field"><label htmlFor="stock-loc-code">Code</label><input id="stock-loc-code" required maxLength={40} value={form.code} onChange={e=>setForm({...form,code:e.target.value})} placeholder="4C-A"/></div>
   <div className="field"><label htmlFor="stock-loc-name">ชื่อ / Name</label><input id="stock-loc-name" required maxLength={200} value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="ตู้เย็น 4C ชั้น A"/></div>
   <div className="field"><label htmlFor="stock-loc-cond">Storage condition</label><input id="stock-loc-cond" maxLength={200} value={form.storageCondition} onChange={e=>setForm({...form,storageCondition:e.target.value})} placeholder="2-8C"/></div>
   <div className="row stock-inline-actions">{editing&&<button type="button" className="button secondary" onClick={()=>{setEditing(null);setForm(empty);}}>ยกเลิก</button>}<button className="button" disabled={busy}>{editing?"บันทึกแก้ไข / Save edit":"เพิ่ม / Add"}</button></div>
  </form>}
  <div className="table-scroll"><table className="data-table"><thead><tr><th>Code</th><th>ชื่อ / Name</th><th>Storage condition</th><th>รูป</th><th>Status</th>{canWrite&&<th/>}</tr></thead>
   <tbody>{data.locations.map(l=><tr key={l.id}><td className="mono">{l.code}</td><td>{l.name}</td><td>{l.storageCondition??"-"}</td>
    <td><button type="button" className="button secondary small" onClick={()=>setPhotos(photos===l.id?null:l.id)} aria-expanded={photos===l.id}>{l.photoCount} รูป</button></td>
    <td>{l.isActive?<span className="badge success">Active</span>:<span className="badge neutral">Inactive</span>}</td>
    {canWrite&&<td className="row">
     <button type="button" className="button secondary small" onClick={()=>{setEditing(l);setForm({code:l.code,name:l.name,storageCondition:l.storageCondition??""});}}>แก้ไข</button>
     <button type="button" className="button secondary small" disabled={busy} onClick={()=>void run(()=>stockApi(`/api/stock/locations/${l.id}`,"PATCH",{isActive:!l.isActive}),"อัปเดต location แล้ว","อัปเดตไม่สำเร็จ")}>{l.isActive?"ปิดใช้งาน":"เปิดใช้งาน"}</button>
     <button type="button" className="button secondary small" disabled={busy} onClick={()=>{if(window.confirm(`ลบ location ${l.code}?`))void run(()=>stockApi(`/api/stock/locations/${l.id}`,"DELETE"),"ลบ location แล้ว","ลบไม่สำเร็จ");}}>ลบ</button>
    </td>}</tr>)}</tbody></table></div>
  {!data.locations.length&&<p className="help">ยังไม่มี location</p>}
  {photos&&<div className="stock-photo-panel"><h3>รูปตำแหน่ง {data.locations.find(l=>l.id===photos)?.code}</h3><StockPhotoGallery key={photos} target="location" targetId={photos} canWrite={canWrite} onChanged={()=>void saved("")}/></div>}
 </section>;
}

type ItemForm={itemCode:string;name:string;categoryId:string;unit:string;minimumStock:string;expiryWarningDays:string;defaultIssueQty:string;storageCondition:string;catalogNo:string;manufacturer:string;trackLot:boolean;trackExpiry:boolean;locationIds:string[];vendorIds:string[]};
const blankItem=(categoryId:string):ItemForm=>({itemCode:"",name:"",categoryId,unit:"",minimumStock:"0",expiryWarningDays:"90",defaultIssueQty:"",storageCondition:"",catalogNo:"",manufacturer:"",trackLot:true,trackExpiry:true,locationIds:[],vendorIds:[]});
const formOf=(i:StockItem):ItemForm=>({itemCode:i.itemCode,name:i.name,categoryId:i.categoryId,unit:i.unit,minimumStock:String(i.minimumStock),expiryWarningDays:String(i.expiryWarningDays),defaultIssueQty:i.defaultIssueQty==null?"":String(i.defaultIssueQty),
 storageCondition:i.storageCondition??"",catalogNo:i.catalogNo??"",manufacturer:i.manufacturer??"",trackLot:i.trackLot,trackExpiry:i.trackExpiry,locationIds:i.locationIds,vendorIds:i.vendorIds});

function Items({data,canWrite,saved,failed}:{data:StockWorkspace;canWrite:boolean;saved:Saved;failed:Failed}){
 const activeCategories=data.categories.filter(c=>c.isActive);
 const [form,setForm]=useState<ItemForm>(blankItem(activeCategories[0]?.id??"")),[editing,setEditing]=useState<StockItem|null>(null),[busy,setBusy]=useState(false),[q,setQ]=useState("");
 const set=<K extends keyof ItemForm>(k:K,v:ItemForm[K])=>setForm(f=>({...f,[k]:v}));
 const toggle=(k:"locationIds"|"vendorIds",id:string)=>setForm(f=>({...f,[k]:f[k].includes(id)?f[k].filter(x=>x!==id):[...f[k],id]}));
 const run=async(fn:()=>Promise<unknown>,ok:string,fail:string)=>{setBusy(true);try{await fn();await saved(ok);}catch(e){failed(errorText(e,fail));}finally{setBusy(false);}};
 async function submit(e:React.FormEvent){
  e.preventDefault();
  const body={itemCode:form.itemCode,name:form.name,categoryId:form.categoryId,unit:form.unit,minimumStock:Number(form.minimumStock||0),expiryWarningDays:Number(form.expiryWarningDays||0),
   defaultIssueQty:form.defaultIssueQty?Number(form.defaultIssueQty):null,storageCondition:form.storageCondition||null,catalogNo:form.catalogNo||null,manufacturer:form.manufacturer||null,
   trackLot:form.trackLot,trackExpiry:form.trackLot&&form.trackExpiry,locationIds:form.locationIds,vendorIds:form.vendorIds};
  await run(async()=>{if(editing)await stockApi(`/api/stock/items/${editing.id}`,"PATCH",body);else await stockApi("/api/stock/items","POST",body);setEditing(null);setForm(blankItem(activeCategories[0]?.id??""));},
   editing?"อัปเดต item แล้ว / Item updated":"เพิ่ม item แล้ว / Item created",editing?"อัปเดตไม่สำเร็จ":"บันทึกไม่สำเร็จ");
 }
 const term=q.trim().toLowerCase(),list=data.items.filter(i=>!term||`${i.itemCode} ${i.name} ${i.categoryName}`.toLowerCase().includes(term));
 return <section className="stock-section">
  {canWrite&&<form className="stock-panel stock-item-form" onSubmit={submit}>
   <h3>{editing?"แก้ไข item / Edit item":"เพิ่ม item / Add item"}</h3>
   {!activeCategories.length&&<p className="notice warning-notice">เพิ่ม category ก่อน</p>}
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-it-code">Item code</label><input id="stock-it-code" required maxLength={60} value={form.itemCode} onChange={e=>set("itemCode",e.target.value)}/></div>
    <div className="field"><label htmlFor="stock-it-name">ชื่อ / Name</label><input id="stock-it-name" required maxLength={300} value={form.name} onChange={e=>set("name",e.target.value)}/></div>
    <div className="field"><label htmlFor="stock-it-cat">Category</label><select id="stock-it-cat" required value={form.categoryId} onChange={e=>set("categoryId",e.target.value)}>{data.categories.filter(c=>c.isActive||c.id===form.categoryId).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
    <div className="field"><label htmlFor="stock-it-unit">Unit</label><input id="stock-it-unit" required maxLength={40} value={form.unit} onChange={e=>set("unit",e.target.value)}/></div>
    <div className="field"><label htmlFor="stock-it-min">Minimum</label><input id="stock-it-min" type="number" min="0" step="0.001" value={form.minimumStock} onChange={e=>set("minimumStock",e.target.value)}/></div>
    <div className="field"><label htmlFor="stock-it-warn">Expiry warning days</label><input id="stock-it-warn" type="number" min="0" max="3650" step="1" value={form.expiryWarningDays} onChange={e=>set("expiryWarningDays",e.target.value)}/></div>
    <div className="field"><label htmlFor="stock-it-dq">Default issue qty (ตัด stock prefill)</label><input id="stock-it-dq" type="number" min="0.001" step="0.001" value={form.defaultIssueQty} onChange={e=>set("defaultIssueQty",e.target.value)}/></div>
    <div className="field"><label htmlFor="stock-it-cond">Storage condition</label><input id="stock-it-cond" maxLength={200} value={form.storageCondition} onChange={e=>set("storageCondition",e.target.value)} placeholder="2-8C"/></div>
    <div className="field"><label htmlFor="stock-it-cat-no">Catalog no</label><input id="stock-it-cat-no" maxLength={120} value={form.catalogNo} onChange={e=>set("catalogNo",e.target.value)}/></div>
    <div className="field"><label htmlFor="stock-it-mfr">Manufacturer</label><input id="stock-it-mfr" maxLength={200} value={form.manufacturer} onChange={e=>set("manufacturer",e.target.value)}/></div>
   </div>
   <div className="row stock-checks">
    <label><input type="checkbox" checked={form.trackLot} onChange={e=>setForm(f=>({...f,trackLot:e.target.checked,trackExpiry:e.target.checked&&f.trackExpiry}))}/> Track lot</label>
    <label><input type="checkbox" checked={form.trackExpiry} disabled={!form.trackLot} onChange={e=>set("trackExpiry",e.target.checked)}/> Track expiry</label>
   </div>
   {editing&&<p className="help">ถ้า item นี้มี transaction แล้ว ระบบอาจไม่อนุญาตให้เปลี่ยน Lot/Expiry tracking เพื่อป้องกัน ledger เพี้ยน</p>}
   <fieldset className="stock-multi"><legend>Location เริ่มต้น / Default locations</legend><p className="help">เลือกได้หลาย location ระบบจะเลือกให้อัตโนมัติตอนรับ-จ่าย stock item นี้</p>
    <div className="stock-chips">{data.locations.filter(l=>l.isActive||form.locationIds.includes(l.id)).map(l=><label key={l.id} className="stock-chip"><input type="checkbox" checked={form.locationIds.includes(l.id)} onChange={()=>toggle("locationIds",l.id)}/> {l.code} · {l.name}</label>)}{!data.locations.length&&<span className="help">ยังไม่มี location</span>}</div></fieldset>
   <fieldset className="stock-multi"><legend>Vendor ที่ได้รับอนุมัติ / Approved vendors</legend><p className="help">ผูก vendor กับ item อย่างชัดเจนเพื่อใช้กับใบรับเข้าใหม่</p>
    <div className="stock-chips">{data.vendorOptions.filter(v=>v.isActive||form.vendorIds.includes(v.id)).map(v=><label key={v.id} className="stock-chip"><input type="checkbox" checked={form.vendorIds.includes(v.id)} onChange={()=>toggle("vendorIds",v.id)}/> {v.code} · {v.name}</label>)}{!data.vendorOptions.some(v=>v.isActive)&&<span className="help">ยังไม่มี vendor ที่ใช้งาน ให้สร้างในแท็บ Vendors ก่อน</span>}</div></fieldset>
   <div className="row stock-inline-actions">{editing&&<button type="button" className="button secondary" onClick={()=>{setEditing(null);setForm(blankItem(activeCategories[0]?.id??""));}}>ยกเลิก</button>}<button className="button" disabled={busy||!form.categoryId}>{editing?"บันทึกแก้ไข / Save edit":"เพิ่ม item / Add item"}</button></div>
   {editing&&<ItemBarcodes item={data.items.find(i=>i.id===editing.id)??editing} saved={saved} failed={failed}/>}
   {editing&&<div className="stock-photo-panel"><h3>รูปน้ำยา</h3><StockPhotoGallery key={editing.id} target="item" targetId={editing.id} canWrite={canWrite} onChanged={()=>void saved("")}/></div>}
  </form>}
  <input type="search" value={q} onChange={e=>setQ(e.target.value)} placeholder="ค้นหา item code, ชื่อ, หมวดหมู่" aria-label="ค้นหา item"/>
  <div className="table-scroll"><table className="data-table"><thead><tr><th>Item code</th><th>ชื่อ / Name</th><th>Category</th><th className="num">Minimum</th><th>รูป</th><th>Status</th>{canWrite&&<th/>}</tr></thead>
   <tbody>{list.map(i=><tr key={i.id}><td className="mono">{i.itemCode}</td><td>{i.name}</td><td>{i.categoryName}</td><td className="num">{formatQuantity(i.minimumStock)} {i.unit}</td><td>{i.photoCount}</td>
    <td>{i.isActive?<span className="badge success">Active</span>:<span className="badge neutral">Inactive</span>}</td>
    {canWrite&&<td className="row">
     <button type="button" className="button secondary small" onClick={()=>{setEditing(i);setForm(formOf(i));window.scrollTo({top:0,behavior:"smooth"});}}>แก้ไข</button>
     <button type="button" className="button secondary small" disabled={busy} onClick={()=>void run(()=>stockApi(`/api/stock/items/${i.id}`,"PATCH",{isActive:!i.isActive}),"อัปเดต item แล้ว / Item updated","อัปเดตไม่สำเร็จ")}>{i.isActive?"ปิดใช้งาน":"เปิดใช้งาน"}</button>
     <button type="button" className="button secondary small" disabled={busy} onClick={()=>{if(window.confirm(`ลบ item ${i.itemCode}?`))void run(()=>stockApi(`/api/stock/items/${i.id}`,"DELETE"),"ลบ item แล้ว","ลบไม่สำเร็จ");}}>ลบ</button>
    </td>}</tr>)}</tbody></table></div>
 </section>;
}

/** Manufacturer barcode(s) of an item (BM item "Manufacturer barcode"): scan or type a box barcode; a GS1 code is kept by its GTIN. */
function ItemBarcodes({item,saved,failed}:{item:StockItem;saved:Saved;failed:Failed}){
 const [value,setValue]=useState(""),[busy,setBusy]=useState(false);
 const run=async(fn:()=>Promise<unknown>,ok:string)=>{setBusy(true);try{await fn();setValue("");await saved(ok);}catch(e){failed(errorText(e));}finally{setBusy(false);}};
 return <fieldset className="stock-multi"><legend>Manufacturer barcode</legend>
  <p className="help">ใช้สแกนเบิกและรับของ · ระบบจำให้อัตโนมัติเมื่อสแกนตอนรับของ</p>
  <div className="stock-chips">{item.barcodes.map(b=><span key={b.id} className="stock-chip"><span className="mono">{b.barcode}</span>
   <button type="button" className="button secondary small" disabled={busy} onClick={()=>void run(()=>stockApi(`/api/stock/item-barcodes/${b.id}`,"DELETE"),"นำบาร์โค้ดออกแล้ว")}>นำออก</button></span>)}
   {!item.barcodes.length&&<span className="help">ยังไม่มีบาร์โค้ด</span>}</div>
  <div className="row"><input aria-label="Manufacturer barcode" className="mono" maxLength={200} value={value} onChange={e=>setValue(e.target.value)} placeholder="Scan barcode"
   onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();if(value.trim())void run(()=>stockApi("/api/stock/item-barcodes","POST",{itemId:item.id,barcode:value.trim()}),"ผูกบาร์โค้ดแล้ว");}}}/>
   <button type="button" className="button secondary small" disabled={busy||!value.trim()} onClick={()=>void run(()=>stockApi("/api/stock/item-barcodes","POST",{itemId:item.id,barcode:value.trim()}),"ผูกบาร์โค้ดแล้ว")}>เพิ่ม</button></div>
 </fieldset>;
}
