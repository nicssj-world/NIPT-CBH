"use client";
import {useEffect,useRef,useState} from "react";
import Link from "next/link";
import type {Signer} from "../../../packages/stock/evaluation";
import {stockApi,errorText} from "./stock-api";
import "../shared/console.css";
import "./stock.css";

// Port of Stock-BM signature-settings.tsx and position-cell.tsx (labels kept): one's own position and a drawn or uploaded signature
// (stored as PNG, visible only to its owner, copied into a report when it is finalized), and the positions of the other stock users.
type Mine={position:string|null;hasSignature:boolean;signaturePng:string|null};
const toPng=(file:File)=>new Promise<string>((resolve,reject)=>{const img=new Image();const url=URL.createObjectURL(file);img.onload=()=>{
 const scale=Math.min(1,600/img.width,240/img.height),c=document.createElement("canvas");c.width=Math.max(1,Math.round(img.width*scale));c.height=Math.max(1,Math.round(img.height*scale));
 c.getContext("2d")!.drawImage(img,0,0,c.width,c.height);URL.revokeObjectURL(url);resolve(c.toDataURL("image/png"));};img.onerror=()=>{URL.revokeObjectURL(url);reject(new Error("bad image"));};img.src=url;});

export function SignatureSettings({userId}:{userId:string}){
 const [mine,setMine]=useState<Mine|null>(null),[signers,setSigners]=useState<Signer[]>([]),[position,setPosition]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState<{tone:"success"|"danger";text:string}|null>(null);
 const canvas=useRef<HTMLCanvasElement>(null),drawing=useRef(false),drawn=useRef(false);
 const load=async()=>{const [m,s]=await Promise.all([stockApi<Mine>("/api/stock/signers?me=1"),stockApi<Signer[]>("/api/stock/signers")]);setMine(m);setSigners(s);setPosition(m.position??"");};
 useEffect(()=>{let live=true;Promise.all([stockApi<Mine>("/api/stock/signers?me=1"),stockApi<Signer[]>("/api/stock/signers")]).then(([m,s])=>{if(live){setMine(m);setSigners(s);setPosition(m.position??"");}},e=>{if(live)setNotice({tone:"danger",text:errorText(e)});});return()=>{live=false;};},[]);
 const act=async(fn:()=>Promise<unknown>,ok:string)=>{setBusy(true);setNotice(null);try{await fn();await load();setNotice({tone:"success",text:ok});}catch(e){setNotice({tone:"danger",text:errorText(e,"ทำรายการไม่สำเร็จ")});}finally{setBusy(false);}};
 const point=(e:React.PointerEvent<HTMLCanvasElement>)=>{const r=e.currentTarget.getBoundingClientRect();return {x:(e.clientX-r.left)*e.currentTarget.width/r.width,y:(e.clientY-r.top)*e.currentTarget.height/r.height};};
 const down=(e:React.PointerEvent<HTMLCanvasElement>)=>{const ctx=e.currentTarget.getContext("2d")!;const p=point(e);ctx.lineWidth=3;ctx.lineCap="round";ctx.strokeStyle="#0b2440";ctx.beginPath();ctx.moveTo(p.x,p.y);drawing.current=true;e.currentTarget.setPointerCapture(e.pointerId);};
 const move=(e:React.PointerEvent<HTMLCanvasElement>)=>{if(!drawing.current)return;const ctx=e.currentTarget.getContext("2d")!;const p=point(e);ctx.lineTo(p.x,p.y);ctx.stroke();drawn.current=true;};
 const clearPad=()=>{const c=canvas.current;if(c)c.getContext("2d")!.clearRect(0,0,c.width,c.height);drawn.current=false;};
 return <section className="stock-console">
  <header className="stock-console-head"><div><Link href="/stock?view=vendors" className="help">← ผู้ขาย</Link><h1>ตำแหน่งและลายเซ็นของฉัน</h1>
   <p className="page-meta">ใช้เมื่อคุณลงนามรายงานประเมินผู้ขาย · เห็นได้เฉพาะเจ้าของ · เอกสารที่ลงนามแล้วเก็บสำเนาลายเซ็น ณ เวลาที่ลงนาม การเปลี่ยนลายเซ็นภายหลังจึงไม่กระทบเอกสารเดิม</p></div></header>
  <div aria-live="polite">{notice&&<p className={notice.tone==="success"?"notice success":"notice"} role={notice.tone==="danger"?"alert":"status"}>{notice.text}</p>}</div>
  <section className="stock-panel"><h3>ตำแหน่ง</h3><p className="help">แสดงใต้ชื่อบนรายงานประเมินผู้ขาย · ต้องมีตำแหน่งจึงถูกเลือกเป็นผู้ลงนามได้</p>
   <div className="row stock-inline-form"><div className="field"><label htmlFor="stock-sg-pos">ตำแหน่ง</label><input id="stock-sg-pos" maxLength={200} value={position} onChange={e=>setPosition(e.target.value)} placeholder="เช่น นักเทคนิคการแพทย์ชำนาญการ"/></div>
    <button type="button" className="button" disabled={busy} onClick={()=>void act(()=>stockApi("/api/stock/signers","POST",{userId,position}),"บันทึกตำแหน่งแล้ว")}>บันทึกตำแหน่ง</button></div></section>
  <section className="stock-panel"><h3>ลายเซ็น</h3>
   <div className="stock-signature-current"><span className="label">ลายเซ็นปัจจุบัน</span>
    {/* eslint-disable-next-line @next/next/no-img-element -- one's own signature as a data URL; next/image inline styles are blocked by the CSP */}
    {mine?.signaturePng?<img src={mine.signaturePng} alt="ลายเซ็นปัจจุบัน"/>:<p className="help">ยังไม่มีลายเซ็น</p>}
    {mine?.hasSignature&&<button type="button" className="button secondary small" disabled={busy} onClick={()=>{if(window.confirm("ลบลายเซ็นของคุณ?"))void act(()=>stockApi("/api/stock/signers","DELETE"),"ลบลายเซ็นแล้ว");}}>ลบลายเซ็น</button>}</div>
   <span className="label">เซ็นใหม่ด้วยนิ้วหรือปากกา</span>
   <canvas ref={canvas} className="stock-signature-pad" width={600} height={200} aria-label="เซ็นใหม่ด้วยนิ้วหรือปากกา" onPointerDown={down} onPointerMove={move} onPointerUp={()=>{drawing.current=false;}} onPointerLeave={()=>{drawing.current=false;}}/>
   <div className="row"><button type="button" className="button secondary small" onClick={clearPad}>ล้าง</button>
    <button type="button" className="button" disabled={busy} onClick={()=>{if(!drawn.current||!canvas.current){setNotice({tone:"danger",text:"กรุณาเซ็นชื่อก่อนบันทึก"});return;}const png=canvas.current.toDataURL("image/png");void act(()=>stockApi("/api/stock/signers","POST",{png}),"บันทึกลายเซ็นแล้ว").then(clearPad);}}>บันทึกลายเซ็นที่เซ็น</button></div>
   <p className="help">หรือ อัปโหลดรูปลายเซ็น (PNG, JPG หรือ WebP)</p>
   <input type="file" accept="image/png,image/jpeg,image/webp" aria-label="อัปโหลดรูปลายเซ็น" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void toPng(f).then(png=>act(()=>stockApi("/api/stock/signers","POST",{png}),"บันทึกลายเซ็นแล้ว"),()=>setNotice({tone:"danger",text:"เปิดรูปไม่ได้"}));}}/>
  </section>
  <section className="stock-panel"><h3>ตำแหน่งของผู้ใช้ stock</h3>
   <div className="table-scroll"><table className="data-table"><thead><tr><th>ชื่อ</th><th>ผู้ใช้</th><th>ตำแหน่ง</th><th>ลายเซ็น</th></tr></thead>
    <tbody>{signers.map(s=><tr key={s.id}><td>{s.name}</td><td className="mono">{s.username}</td><td><PositionCell signer={s} onSaved={()=>void load()}/></td><td>{s.hasSignature?<span className="badge success">มี</span>:<span className="badge neutral">ยังไม่มี</span>}</td></tr>)}</tbody></table></div>
  </section>
 </section>;
}
function PositionCell({signer,onSaved}:{signer:Signer;onSaved:()=>void}){
 const [v,setV]=useState(signer.position??""),[busy,setBusy]=useState(false),[err,setErr]=useState("");
 return <span className="row"><input aria-label={`ตำแหน่ง ${signer.name}`} maxLength={200} value={v} placeholder="ยังไม่ระบุ" onChange={e=>setV(e.target.value)}/>
  {v!==(signer.position??"")&&<button type="button" className="button secondary small" disabled={busy} onClick={async()=>{setBusy(true);setErr("");try{await stockApi("/api/stock/signers","POST",{userId:signer.id,position:v});onSaved();}catch(e){setErr(errorText(e,"บันทึกไม่สำเร็จ"));}finally{setBusy(false);}}}>{busy?"…":"บันทึก"}</button>}
  {err&&<span className="notice">{err}</span>}</span>;
}
