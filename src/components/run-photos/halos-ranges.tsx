"use client";
/**
 * LN Halos numbers of the tubes in a photo (Owner 2026-12-01): the tubes need not be consecutive, so a photo takes several rows, each
 * "ตั้งแต่" with an optional "ถึง" (empty = one tube). Only the 12-character base YYBYYMMDDNNN counts; a suffix (D, -1, -2, R) is ignored,
 * as the server does. A row left fully empty is ignored.
 */
import {useState} from "react";
import {newKey} from "./photo-client";

export type HalosSpan={from:string;to:string};
type Row={key:string;from:string;to:string};
const HALOS=/^[0-9]{2}B[0-9]{9}$/;
const base=(v:string)=>v.trim().toUpperCase().slice(0,12);
const row=(from="",to=""):Row=>({key:newKey(),from,to});

/** "A – B, C" for display; one number shows once. */
export const halosSpansText=(spans:readonly HalosSpan[]|null|undefined)=>spans?.length?spans.map(s=>s.from===s.to?s.from:`${s.from} – ${s.to}`).join(", "):null;

export function useHalosRows(initial:readonly HalosSpan[]=[]){
 const [rows,setRows]=useState<Row[]>(()=>initial.length?initial.map(s=>row(s.from,s.from===s.to?"":s.to)):[row()]);
 const errors=rows.map(r=>{
  if(!r.from.trim()&&!r.to.trim())return "";
  if(!r.from.trim())return "ระบุเลข \"ตั้งแต่\" ก่อน";
  const f=base(r.from),t=base(r.to)||f;
  if(!HALOS.test(f)||!HALOS.test(t))return "เลข LN Halos มีรูปแบบ เช่น 26B261018001";
  return t<f?"เลข LN Halos \"ถึง\" ต้องไม่น้อยกว่า \"ตั้งแต่\"":"";
 });
 const spans:HalosSpan[]=rows.filter(r=>r.from.trim()).map(r=>{const f=base(r.from);return {from:f,to:base(r.to)||f};});
 return {rows,setRows,errors,spans,filled:spans.length>0,valid:errors.every(e=>!e),reset:()=>setRows([row()])};
}

/** `choices` turns both inputs into a combo: pick from the <datalist> of that id, or keep typing; `onType` lets the owner refresh the list. */
export function HalosRangesField({id,state,disabled,choices}:{id:string;state:ReturnType<typeof useHalosRows>;disabled?:boolean;choices?:{listId:string;onType:(text:string)=>void}}){
 const {rows,setRows,errors}=state;
 const set=(key:string,patch:Partial<Row>)=>{setRows(list=>list.map(r=>r.key===key?{...r,...patch}:r));choices?.onType(patch.from??patch.to??"");};
 const combo=(value:string)=>choices?{list:choices.listId,onFocus:()=>choices.onType(value)}:{};
 return <div className="halos-rows">
  {rows.map((r,i)=><div key={r.key}>
   <div className="photo-range halos-row">
    <input id={i===0?id:undefined} {...combo(r.from)} className="mono" aria-label={`LN Halos ตั้งแต่ แถวที่ ${i+1}`} placeholder="ตั้งแต่ เช่น 26B261124001" value={r.from} disabled={disabled}
     onChange={e=>set(r.key,{from:e.target.value.trim().toUpperCase()})} aria-invalid={!!errors[i]} spellCheck={false} autoComplete="off"/>
    <span>ถึง</span>
    <input {...combo(r.to)} className="mono" aria-label={`LN Halos ถึง แถวที่ ${i+1}`} placeholder="ถึง (หลอดเดียวเว้นว่าง)" value={r.to} disabled={disabled}
     onChange={e=>set(r.key,{to:e.target.value.trim().toUpperCase()})} aria-invalid={!!errors[i]} spellCheck={false} autoComplete="off"/>
    {rows.length>1?<button type="button" className="button secondary small" disabled={disabled} onClick={()=>setRows(list=>list.filter(x=>x.key!==r.key))} aria-label={`ลบแถวที่ ${i+1}`}>✕</button>:<span aria-hidden="true"/>}
   </div>
   {errors[i]&&<p className="field-error" role="alert">แถวที่ {i+1}: {errors[i]}</p>}
  </div>)}
  {rows.length<100&&<button type="button" className="button secondary small halos-add" disabled={disabled} onClick={()=>setRows(list=>[...list,row()])}>+ เพิ่มเลข/ช่วง</button>}
 </div>;
}
