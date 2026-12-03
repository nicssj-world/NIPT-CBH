"use client";
import {useRef,useState} from "react";
import {BOX_LABEL_MAX,isBoxLabelTotal} from "../../../packages/stock/box-label";
import {Dialog} from "../p2/shared";
import {LabIcon} from "../shared/lab-icons";

/** ฉลากกล่อง (Owner 2026-12-03): type the total, preview the stickers (the same server document that is printed), print. */
export function BoxLabelDialog({onClose}:{onClose:()=>void}){
 const [input,setInput]=useState(""),[loaded,setLoaded]=useState<number|null>(null);
 const frame=useRef<HTMLIFrameElement>(null),total=/^\d+$/.test(input)?Number(input):Number.NaN,valid=isBoxLabelTotal(total);
 return <Dialog title="พิมพ์ฉลากกล่อง" onClose={onClose}>
  <form className="stock-box-label" onSubmit={e=>{e.preventDefault();if(valid&&loaded===total)frame.current?.contentWindow?.print();}}>
   <div className="field"><label htmlFor="stock-box-total">จำนวนทั้งหมด (กล่อง)</label><input id="stock-box-total" type="number" inputMode="numeric" min={1} max={BOX_LABEL_MAX} step={1} autoFocus value={input} onChange={e=>{setInput(e.target.value);setLoaded(null);}}/></div>
   {valid?<iframe ref={frame} key={total} title="ตัวอย่างฉลากกล่อง" src={`/api/stock/box-labels?total=${total}`} onLoad={()=>setLoaded(total)}/>
    :<p className="help" role={input?"alert":undefined}>กรอกจำนวนทั้งหมด 1–{BOX_LABEL_MAX} กล่อง</p>}
   <div className="dialog-actions stock-box-label-footer"><span className="help" aria-live="polite">{valid?`${total} ฉลาก · ${Math.ceil(total/2)} ดวง (50 × 20 มม.)`:""}</span>
    <button className="button" type="submit" disabled={!valid||loaded!==total}><LabIcon name="printer"/>พิมพ์</button></div>
  </form>
 </Dialog>;
}
