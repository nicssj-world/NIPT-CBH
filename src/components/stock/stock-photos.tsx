"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import type {StockPhoto} from "../../../packages/stock/photos";
import {displayBeDateTime} from "../../../packages/domain/thai-date";
import {stockApi,uploadStockPhoto,stockPhotoUrl,errorText} from "./stock-api";

/** รูปน้ำยา / รูปตำแหน่งจัดเก็บ (Owner 2026-12-01, wording set A): "+ เพิ่มรูป", "รูปหลัก", "ตั้งเป็นรูปหลัก", "นำรูปออก".
 *  An item has one main photo (shown in the stock list); a location has photos only. */
export function StockPhotoGallery({target,targetId,canWrite,onChanged}:{target:"item"|"location";targetId:string;canWrite:boolean;onChanged?:()=>void}){
 const [photos,setPhotos]=useState<StockPhoto[]|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[open,setOpen]=useState<StockPhoto|null>(null);
 const input=useRef<HTMLInputElement>(null);
 const url=`/api/stock/photos?${target}=${encodeURIComponent(targetId)}`;
 const load=useCallback(async()=>{try{setPhotos(await stockApi<StockPhoto[]>(url));}catch(e){setError(errorText(e,"โหลดรูปไม่สำเร็จ"));setPhotos([]);}},[url]);
 // The gallery is keyed by its target (callers pass key), so a new target starts from a fresh state.
 useEffect(()=>{let live=true;stockApi<StockPhoto[]>(url).then(p=>{if(live)setPhotos(p);},e=>{if(live){setError(errorText(e,"โหลดรูปไม่สำเร็จ"));setPhotos([]);}});return()=>{live=false;};},[url]);
 async function add(files:FileList|null){
  if(!files?.length)return;setBusy(true);setError("");
  try{for(const file of Array.from(files))await uploadStockPhoto(file,{target,targetId});}
  catch(e){setError(errorText(e,"อัปโหลดไม่สำเร็จ กรุณาลองอีกครั้ง"));}
  finally{setBusy(false);if(input.current)input.current.value="";await load();onChanged?.();}
 }
 async function act(photo:StockPhoto,method:"PATCH"|"DELETE"){
  if(method==="DELETE"&&!window.confirm("นำรูปนี้ออก?"))return;
  setBusy(true);setError("");
  try{await stockApi(`/api/stock/photos/${photo.id}`,method);setOpen(null);await load();onChanged?.();}catch(e){setError(errorText(e));}finally{setBusy(false);}
 }
 return <section className="stock-photos" aria-label={target==="item"?"รูปน้ำยา":"รูปตำแหน่งจัดเก็บ"}>
  {canWrite&&<div className="stock-photos-bar">
   <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple hidden onChange={e=>void add(e.target.files)}/>
   <button type="button" className="button secondary small" disabled={busy} onClick={()=>input.current?.click()}>{busy?"กำลังอัปโหลด…":"+ เพิ่มรูป"}</button>
  </div>}
  {error&&<p className="notice" role="alert">{error}</p>}
  {photos===null?<p className="help">กำลังโหลดรูป…</p>:!photos.length?<p className="help">ยังไม่มีรูป</p>:
   <ul className="stock-photo-grid">{photos.map(p=><li key={p.id} className={p.isPrimary?"is-primary":""}>
    <button type="button" className="stock-photo-thumb" onClick={()=>setOpen(p)} aria-label={`เปิดรูป ${p.caption||p.originalName}`}>
     {/* eslint-disable-next-line @next/next/no-img-element -- next/image inline styles are blocked by the CSP */}
     <img src={stockPhotoUrl(p.id,"thumb")} alt={p.caption||p.originalName} loading="lazy"/>
    </button>
    {p.isPrimary&&<span className="badge success stock-photo-flag">รูปหลัก</span>}
    {canWrite&&<div className="stock-photo-actions">
     {target==="item"&&!p.isPrimary&&<button type="button" className="button secondary small" disabled={busy} onClick={()=>void act(p,"PATCH")}>ตั้งเป็นรูปหลัก</button>}
     <button type="button" className="button secondary small" disabled={busy} onClick={()=>void act(p,"DELETE")}>นำรูปออก</button>
    </div>}
   </li>)}</ul>}
  {open&&<div className="stock-lightbox" role="dialog" aria-modal="true" aria-label="รูปขนาดเต็ม" onClick={()=>setOpen(null)}>
   <figure onClick={e=>e.stopPropagation()}>
    {/* eslint-disable-next-line @next/next/no-img-element -- next/image inline styles are blocked by the CSP */}
    <img src={stockPhotoUrl(open.id,"original")} alt={open.caption||open.originalName}/>
    <figcaption>{open.isPrimary&&<span className="badge success">รูปหลัก</span>} {open.caption} <span className="help">{displayBeDateTime(open.uploadedAt)} · {open.uploadedByName}</span></figcaption>
    <button type="button" className="button secondary small" onClick={()=>setOpen(null)}>ปิด</button>
   </figure>
  </div>}
 </section>;
}
