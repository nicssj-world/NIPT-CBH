"use client";
import {useRef,useState} from "react";
import {BOX_LABEL_MAX,isBoxLabelDate,isBoxLabelTotal} from "../../../packages/stock/box-label";
import {bangkokIsoDay} from "../../../packages/domain/thai-date";
import {Dialog} from "../p2/shared";
import {LabIcon} from "../shared/lab-icons";
import {ThaiDateInput} from "../shared/thai-date-input";

/** ฉลากกล่อง (Owner 2026-12-03): type the total, choose "วันที่รับ" (today by default, Owner 2026-12-14), preview the stickers
 *  (the same server document that is printed), print. */
export function BoxLabelDialog({onClose}:{onClose:()=>void}){
 const [input,setInput]=useState(""),[date,setDate]=useState(()=>bangkokIsoDay()),[loaded,setLoaded]=useState<string|null>(null);
 const frame=useRef<HTMLIFrameElement>(null),total=/^\d+$/.test(input)?Number(input):Number.NaN,totalOk=isBoxLabelTotal(total),valid=totalOk&&isBoxLabelDate(date);
 const src=`/api/stock/box-labels?total=${total}&date=${date}`;
 return <Dialog title="พิมพ์ฉลากกล่อง" onClose={onClose}>
  <form className="stock-box-label" onSubmit={e=>{e.preventDefault();if(valid&&loaded===src)frame.current?.contentWindow?.print();}}>
   <div className="field"><label htmlFor="stock-box-total">จำนวนทั้งหมด (กล่อง)</label><input id="stock-box-total" type="number" inputMode="numeric" min={1} max={BOX_LABEL_MAX} step={1} autoFocus value={input} onChange={e=>{setInput(e.target.value);setLoaded(null);}}/></div>
   <div className="field"><label htmlFor="stock-box-date">วันที่รับ</label><ThaiDateInput id="stock-box-date" required value={date} onChange={v=>{if(v!==date){setDate(v);setLoaded(null);}}}/></div>
   {valid?<iframe ref={frame} key={src} title="ตัวอย่างฉลากกล่อง" src={src} onLoad={()=>setLoaded(src)}/>
    :<p className="help" role={input?"alert":undefined}>{totalOk?"กรอกวันที่รับ":`กรอกจำนวนทั้งหมด 1–${BOX_LABEL_MAX} กล่อง`}</p>}
   <div className="dialog-actions stock-box-label-footer"><span className="help" aria-live="polite">{valid?`${total} ฉลาก · ${Math.ceil(total/2)} ดวง (50 × 20 มม.)`:""}</span>
    <button className="button" type="submit" disabled={!valid||loaded!==src}><LabIcon name="printer"/>พิมพ์</button></div>
  </form>
 </Dialog>;
}
