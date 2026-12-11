"use client";
import {useState} from "react";
import {createPortal} from "react-dom";
import {Dialog,Ln} from "../p2/shared";
import {labApi,failureText,bkk} from "../p4/lab-api";
import type {ResultNote} from "../../../packages/results/result-note";
import "./result-note.css";

/** หมายเหตุผลตรวจ (Owner 2026-12-11). The note as text: line breaks kept, who saved it and when. */
export function ResultNoteText({note}:{note:ResultNote}){
 return <><p className="result-note-body">{note.body}</p><p className="result-note-meta">บันทึกโดย {note.by} · {bkk(note.at)}</p></>;
}

/** ANC (doctors and nurses) see this before the result, every time it is opened, like the High Risk warning on ลงผลสปสช. */
export function ResultNotePopup({note,ln,onCancel,onProceed}:{note:ResultNote;ln?:string|null;onCancel:()=>void;onProceed:()=>void}){
 return <Dialog title="หมายเหตุจากห้องปฏิบัติการ" onClose={onCancel}>
  <div className="result-note-popup" role="alert">
   {ln&&<p className="result-note-who">LN <Ln value={ln}/></p>}
   <ResultNoteText note={note}/>
  </div>
  <div className="row result-note-actions">
   <button type="button" className="button secondary" onClick={onCancel}>ยกเลิก</button>
   <button type="button" className="button" autoFocus onClick={onProceed}>รับทราบ เปิดผลตรวจ</button>
  </div>
 </Dialog>;
}

/** The Lab writes, edits or removes the note of an issued result (the round that holds it). Empty text = remove. */
export function ResultNoteEditor({caseId,roundId,ln,note,onClose,onSaved}:{caseId:string;roundId:string;ln?:string|null;note:ResultNote|null;onClose:()=>void;onSaved:(note:ResultNote|null)=>void}){
 const [text,setText]=useState(note?.body??""),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const save=async(body:string)=>{setBusy(true);setError("");
  try{const r=await labApi<{note:ResultNote|null}>(`/api/p5/cases/${caseId}/result-note`,{roundId,body});onSaved(r.note);}
  catch(e){setError(failureText(e));}finally{setBusy(false);}};
 const dirty=text.trim()!==(note?.body??"");
 return createPortal(<Dialog title="หมายเหตุผลตรวจ" onClose={onClose} dirty={dirty}>
  <div className="stack">
   {ln&&<p className="result-note-who">LN <Ln value={ln}/></p>}
   <label className="field"><span>หมายเหตุถึงแพทย์และพยาบาล ANC (แสดงเป็น popup ก่อนเปิดผลตรวจ)</span>
    <textarea rows={5} maxLength={1000} value={text} onChange={e=>setText(e.target.value)} autoFocus/></label>
   <p className="help">{text.length}/1000 ตัวอักษร</p>
   {note&&<p className="result-note-meta">ล่าสุด: บันทึกโดย {note.by} · {bkk(note.at)}</p>}
   {error&&<p className="notice" role="alert">{error}</p>}
  </div>
  <div className="row result-note-actions">
   {note&&<button type="button" className="button danger secondary" disabled={busy} onClick={()=>save("")}>ลบหมายเหตุ</button>}
   <button type="button" className="button secondary" disabled={busy} onClick={onClose}>ยกเลิก</button>
   <button type="button" className="button" disabled={busy||!dirty||!text.trim()} onClick={()=>save(text)}>บันทึกหมายเหตุ</button>
  </div>
 </Dialog>,document.body);
}

/** The popup comes first when ANC (notePopup) opens a current result that has a Lab note, until "รับทราบ เปิดผลตรวจ" in this view. */
export const noteGateOpen=(d:{notePopup?:boolean}|null|undefined,round:{result:unknown;note:ResultNote|null}|null|undefined,acknowledged:boolean)=>
 !!(d?.notePopup&&round?.result&&round.note&&!acknowledged);
