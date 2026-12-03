"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import type {DestructionRecord} from "../../../packages/destruction/service";
import {bangkokIsoDay,displayBe,displayBeDateTime} from "../../../packages/domain/thai-date";
import {labApi,failureText} from "../p4/lab-api";
import {Dialog} from "../p2/shared";
import {ThaiDateInput} from "../shared/thai-date-input";
import {HalosRangesField,useHalosRows,halosSpansText} from "../run-photos/halos-ranges";
import "../shared/console.css";
import "./destruction.css";

type Register={records:DestructionRecord[];total:number;page:number;totalPages:number};

/** บันทึกการทำลาย (Owner 2026-12-03): which primary tubes were destroyed, on which day, recorded by whom. */
export function DestructionConsole({canWrite}:{canWrite:boolean}){
 const [data,setData]=useState<Register|null>(null),[q,setQ]=useState(""),[page,setPage]=useState(1),[version,setVersion]=useState(0);
 const [error,setError]=useState(""),[notice,setNotice]=useState(""),[adding,setAdding]=useState(false),[cancelling,setCancelling]=useState<DestructionRecord|null>(null);
 useEffect(()=>{let live=true;const timer=setTimeout(()=>{labApi<Register>(`/api/destruction?q=${encodeURIComponent(q.trim())}&page=${page}`).then(r=>{if(live){setData(r);setError("");}},e=>{if(live)setError(failureText(e));});},250);return()=>{live=false;clearTimeout(timer);};},[q,page,version]);
 const done=(text:string)=>{setAdding(false);setCancelling(null);setNotice(text);setPage(1);setVersion(v=>v+1);};
 return <section className="destruction">
  <header className="destruction-head">
   <div><h1>บันทึกการทำลาย</h1><p className="page-meta">ทะเบียนการทำลาย primary tube — หลอดเลขไหน ทำลายวันไหน ใครเป็นผู้ทำรายการ</p></div>
   {canWrite&&<button type="button" className="button" onClick={()=>{setNotice("");setAdding(true);}}>เพิ่มรายการทำลาย</button>}
  </header>
  <div aria-live="polite">{notice&&<p className="notice success" role="status">{notice}</p>}{error&&<p className="notice" role="alert">{error}</p>}</div>
  <div className="field destruction-search"><label htmlFor="destruction-q">ค้นหา LN Halos</label><input id="destruction-q" type="search" className="mono" placeholder="เช่น 26B261018001" autoComplete="off" value={q} onChange={e=>{setQ(e.target.value);setPage(1);}}/></div>
  {!data?<p className="help">กำลังโหลด…</p>:data.records.length===0?<p className="empty-state">{q.trim()?"ไม่พบรายการทำลายของเลขที่ค้นหา":"ยังไม่มีรายการทำลาย"}</p>:
  <div className="table-wrap" role="region" aria-label="ทะเบียนการทำลาย" tabIndex={0}><table className="data-table">
   <thead><tr><th scope="col">วันที่ทำลาย</th><th scope="col">เลข LN Halos</th><th scope="col">จำนวนหลอด</th><th scope="col">ผู้ทำรายการ</th><th scope="col">บันทึกเมื่อ</th>{canWrite&&<th scope="col">จัดการ</th>}</tr></thead>
   <tbody>{data.records.map(r=><tr key={r.id} className={r.cancelledAt?"is-cancelled":undefined}>
    <td>{displayBe(r.destroyedOn)}</td>
    <td><span className="mono destruction-numbers">{halosSpansText(r.ranges)}</span>{r.note&&<div className="small muted">{r.note}</div>}
     {r.cancelledAt&&<div className="small"><span className="badge danger">ยกเลิกแล้ว</span> {r.cancelReason} · โดย {r.cancelledBy} · {displayBeDateTime(r.cancelledAt)}</div>}</td>
    <td className="num">{r.tubeCount}</td><td>{r.createdBy}</td><td>{displayBeDateTime(r.createdAt)}</td>
    {canWrite&&<td>{!r.cancelledAt&&<button type="button" className="button secondary small" onClick={()=>{setNotice("");setCancelling(r);}}>ยกเลิกรายการ</button>}</td>}
   </tr>)}</tbody>
  </table></div>}
  {data&&data.totalPages>1&&<div className="row destruction-pager"><button type="button" className="button secondary small" disabled={page<=1} onClick={()=>setPage(page-1)}>ก่อนหน้า</button><span className="num">{data.page} / {data.totalPages}</span><button type="button" className="button secondary small" disabled={page>=data.totalPages} onClick={()=>setPage(page+1)}>ถัดไป</button></div>}
  {adding&&<AddDialog onClose={()=>setAdding(false)} onSaved={()=>done("บันทึกรายการทำลายแล้ว")}/>}
  {cancelling&&<CancelDialog record={cancelling} onClose={()=>setCancelling(null)} onSaved={()=>done("ยกเลิกรายการแล้ว")}/>}
 </section>;
}

function AddDialog({onClose,onSaved}:{onClose:()=>void;onSaved:()=>void}){
 const halos=useHalosRows();
 const [day,setDay]=useState(()=>bangkokIsoDay()),[dayValid,setDayValid]=useState(true),[note,setNote]=useState("");
 const [numbers,setNumbers]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const asked=useRef(0);
 // Only numbers that are not destroyed yet are offered; the latest request wins.
 const search=useCallback((text:string)=>{const mine=++asked.current;labApi<{numbers:string[]}>(`/api/destruction/numbers?q=${encodeURIComponent(text.trim())}`).then(r=>{if(mine===asked.current)setNumbers(r.numbers);},()=>undefined);},[]);
 useEffect(()=>{search("");},[search]);
 const ready=halos.filled&&halos.valid&&!!day&&dayValid&&!busy;
 async function save(e:React.FormEvent){e.preventDefault();if(!ready)return;setBusy(true);setError("");
  try{await labApi("/api/destruction",{action:"create",destroyedOn:day,ranges:halos.spans,note});onSaved();}catch(x){setError(failureText(x));}finally{setBusy(false);}}
 return <Dialog title="เพิ่มรายการทำลาย" onClose={onClose} dirty={halos.filled||!!note}>
  <form className="destruction-form" onSubmit={save}>
   <div className="field"><label htmlFor="destruction-from">เลขตัวอย่าง (LN Halos)</label>
    <HalosRangesField id="destruction-from" state={halos} disabled={busy} choices={{listId:"destruction-numbers",onType:search}}/>
    <datalist id="destruction-numbers">{numbers.map(n=><option key={n} value={n}/>)}</datalist>
    <p className="help">พิมพ์บางส่วนแล้วเลือกจากรายการ หรือพิมพ์เต็มเอง · หลอดเดียวเว้นช่อง &quot;ถึง&quot; ว่าง</p></div>
   <div className="field"><label htmlFor="destruction-day">วันที่ทำลาย</label><ThaiDateInput id="destruction-day" required value={day} onChange={setDay} onValidityChange={setDayValid}/></div>
   <div className="field"><label htmlFor="destruction-note">หมายเหตุ (ไม่บังคับ)</label><input id="destruction-note" maxLength={500} value={note} disabled={busy} onChange={e=>setNote(e.target.value)}/></div>
   {error&&<p className="notice" role="alert">{error}</p>}
   <div className="dialog-actions"><button className="button" type="submit" disabled={!ready}>{busy?"กำลังบันทึก…":"บันทึกการทำลาย"}</button></div>
  </form>
 </Dialog>;
}

function CancelDialog({record,onClose,onSaved}:{record:DestructionRecord;onClose:()=>void;onSaved:()=>void}){
 const [reason,setReason]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function save(e:React.FormEvent){e.preventDefault();if(!reason.trim()||busy)return;setBusy(true);setError("");
  try{await labApi("/api/destruction",{action:"cancel",id:record.id,reason});onSaved();}catch(x){setError(failureText(x));}finally{setBusy(false);}}
 return <Dialog title="ยกเลิกรายการทำลาย" onClose={onClose}>
  <form className="destruction-form" onSubmit={save}>
   <p><span className="mono destruction-numbers">{halosSpansText(record.ranges)}</span> · ทำลายวันที่ {displayBe(record.destroyedOn)} · โดย {record.createdBy}</p>
   <p className="help">รายการยังอยู่ในทะเบียนและแสดงว่ายกเลิกแล้ว เลขเหล่านี้จะกลับมาให้เลือกบันทึกได้อีก</p>
   <div className="field"><label htmlFor="destruction-reason">เหตุผลการยกเลิก</label><input id="destruction-reason" required maxLength={500} autoFocus value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></div>
   {error&&<p className="notice" role="alert">{error}</p>}
   <div className="dialog-actions"><button className="button danger" type="submit" disabled={!reason.trim()||busy}>{busy?"กำลังยกเลิก…":"ยืนยันยกเลิกรายการ"}</button></div>
  </form>
 </Dialog>;
}
