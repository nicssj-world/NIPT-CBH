"use client";
import {useCallback,useEffect,useState} from "react";
import type {StockVendor} from "../../../packages/stock/service";
import Link from "next/link";
import {stockApi,errorText} from "./stock-api";

// Port of the vendor master of Stock-BM components/vendor-admin.tsx (labels kept). Vendor evaluation (receipt assessments,
// 8-criteria annual evaluation, signatures) is round S2.
type Saved=(text:string)=>Promise<void>;
type Failed=(text:string)=>void;
const FIELDS:[keyof Form,string,number,string?][]=[["name","ชื่อ vendor",200],["legalName","ชื่อตามหนังสือรับรอง",300],["taxId","เลขประจำตัวผู้เสียภาษี",13],["taxBranchCode","รหัสสาขา",5],
 ["contactPerson","ผู้ติดต่อ",200],["phone","โทรศัพท์",100],["email","อีเมล",200],["address","ที่อยู่",500],["note","หมายเหตุ",1000]];
type Form={name:string;legalName:string;taxId:string;taxBranchCode:string;address:string;contactPerson:string;phone:string;email:string;note:string};
const blank:Form={name:"",legalName:"",taxId:"",taxBranchCode:"00000",address:"",contactPerson:"",phone:"",email:"",note:""};

export function VendorsView({canWrite,saved,failed}:{canWrite:boolean;saved:Saved;failed:Failed}){
 const [vendors,setVendors]=useState<StockVendor[]|null>(null),[form,setForm]=useState<Form>(blank),[editing,setEditing]=useState<StockVendor|null>(null),[busy,setBusy]=useState(false);
 const load=useCallback(async()=>{try{setVendors(await stockApi<StockVendor[]>("/api/stock/vendors"));}catch(e){failed(errorText(e,"โหลด vendor ไม่สำเร็จ"));setVendors([]);}},[failed]);
 useEffect(()=>{let live=true;stockApi<StockVendor[]>("/api/stock/vendors").then(v=>{if(live)setVendors(v);},e=>{if(live){failed(errorText(e,"โหลด vendor ไม่สำเร็จ"));setVendors([]);}});return()=>{live=false;};},[failed]);
 const after=async(text:string)=>{await load();await saved(text);};
 async function submit(e:React.FormEvent){
  e.preventDefault();setBusy(true);
  const body=Object.fromEntries(Object.entries(form).map(([k,v])=>[k,v.trim()||null]));
  try{if(editing){await stockApi(`/api/stock/vendors/${editing.id}`,"PATCH",{...body,expectedUpdatedAt:editing.updatedAt});await after("อัปเดต vendor แล้ว");}
   else{await stockApi("/api/stock/vendors","POST",body);await after("เพิ่ม vendor แล้ว");}
   setEditing(null);setForm(blank);}
  catch(err){failed(errorText(err,editing?"อัปเดต vendor ไม่สำเร็จ":"บันทึก vendor ไม่สำเร็จ"));}finally{setBusy(false);}
 }
 async function setActive(v:StockVendor){
  let note:string|null=null;
  if(v.isActive){note=window.prompt("เหตุผลที่ปิดใช้งานผู้ขาย");if(note===null)return;if(!note.trim()){failed("กรุณาระบุเหตุผลที่ปิดใช้งานผู้ขาย");return;}}
  setBusy(true);
  try{await stockApi(`/api/stock/vendors/${v.id}/active`,"POST",{isActive:!v.isActive,note});await after(v.isActive?"ปิดใช้งาน vendor แล้ว":"เปิดใช้ vendor แล้ว");}
  catch(e){failed(errorText(e,"อัปเดต vendor ไม่สำเร็จ"));}finally{setBusy(false);}
 }
 return <div className="stock-view">
  <header className="stock-head"><div><p className="stock-eyebrow">Vendors</p><h2>ผู้ขาย / Vendors</h2><p className="page-meta">ทะเบียนคู่ค้า · ใช้เป็น master data ก่อนเปิดรับเข้าใหม่</p></div>
   <div className="row"><Link className="button secondary" href="/stock/policy">นโยบายประเมินผู้ขาย</Link>{canWrite&&<Link className="button secondary" href="/stock/signature">ตำแหน่งและลายเซ็นของฉัน</Link>}</div></header>
  {canWrite&&<form className="stock-panel" onSubmit={submit}>
   <h3>{editing?"แก้ไข vendor":"เพิ่ม vendor"}</h3>
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-v-code">Vendor code</label><input id="stock-v-code" disabled value={editing?editing.code:"สร้างอัตโนมัติ"}/><p className="help">{editing?"รหัสนี้คงเดิมเมื่อแก้ไขข้อมูล":"ระบบสร้างรหัสรูปแบบ V0001 อัตโนมัติเมื่อบันทึก"}</p></div>
    {FIELDS.map(([k,label,max])=><div key={k} className={"field"+(k==="address"||k==="note"?" stock-wide":"")}><label htmlFor={`stock-v-${k}`}>{label}</label>
     <input id={`stock-v-${k}`} required={k==="name"} maxLength={max} inputMode={k==="taxId"||k==="taxBranchCode"?"numeric":undefined} type={k==="email"?"email":"text"} value={form[k]} onChange={e=>setForm({...form,[k]:e.target.value})}/></div>)}
   </div>
   <div className="row stock-inline-actions">{editing&&<button type="button" className="button secondary" onClick={()=>{setEditing(null);setForm(blank);}}>ยกเลิก</button>}<button className="button" disabled={busy}>{busy?"กำลังบันทึก…":editing?"บันทึกแก้ไข":"เพิ่ม vendor"}</button></div>
  </form>}
  {vendors===null?<p className="help">กำลังโหลด…</p>:!vendors.length?<p className="help">ยังไม่มี vendor</p>:
  <div className="table-scroll"><table className="data-table"><thead><tr><th>Vendor code</th><th>ชื่อ vendor</th><th>เลขประจำตัวผู้เสียภาษี</th><th>ผู้ติดต่อ</th><th>โทรศัพท์</th><th className="num">Items</th><th>Status</th>{canWrite&&<th/>}</tr></thead>
   <tbody>{vendors.map(v=><tr key={v.id}><td className="mono">{v.code}</td><td><Link href={`/stock/vendors/${v.id}`}>{v.name}</Link>{v.legalName&&<span className="help stock-sub">{v.legalName}</span>}</td><td className="mono">{v.taxId?`${v.taxId} · ${v.taxBranchCode}`:"-"}</td><td>{v.contactPerson??"-"}</td><td>{v.phone??"-"}</td><td className="num">{v.itemCount}</td>
    <td>{v.isActive?<span className="badge success">Active</span>:<span className="badge neutral">Inactive</span>}</td>
    {canWrite&&<td className="row">
     <button type="button" className="button secondary small" onClick={()=>{setEditing(v);setForm({name:v.name,legalName:v.legalName??"",taxId:v.taxId??"",taxBranchCode:v.taxBranchCode,address:v.address??"",contactPerson:v.contactPerson??"",phone:v.phone??"",email:v.email??"",note:v.note??""});window.scrollTo({top:0,behavior:"smooth"});}}>แก้ไข</button>
     <button type="button" className="button secondary small" disabled={busy} onClick={()=>void setActive(v)}>{v.isActive?"ปิดใช้งาน":"เปิดใช้งาน"}</button>
    </td>}</tr>)}</tbody></table></div>}
  {canWrite&&<p className="help">การปิดใช้งานจะเก็บประวัติไว้และกันไม่ให้เลือก vendor นี้ในงานรับเข้าใหม่</p>}
 </div>;
}
