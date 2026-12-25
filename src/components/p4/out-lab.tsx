"use client";
import {useState} from "react";
import {Dialog} from "../p2/shared";
import {labApi,failureText} from "./lab-api";

// ส่ง OUT LAB (Owner 2026-12-23): a short confirmation (Owner chose "ยืนยันสั้น") and a reason per sample that could not be sent
// (Owner chose the explanatory texts).
export const OUT_LAB_REASON:Record<string,string>={
 OUT_LAB_NOT_READY:"อยู่ใน Batch แล้ว หรือยังไม่ได้รับตัวอย่าง",
 OUT_LAB_EQA:"ตัวอย่าง EQA ส่ง OUT LAB ไม่ได้",
 OUT_LAB_NOT_CURRENT:"ไม่ใช่รอบหรือการตรวจล่าสุด",
 OUT_LAB_HISTORICAL:"เคสย้ายจากระบบเดิม",
 OUT_LAB_RESULT_LINKED:"มีผลจับคู่กับตัวอย่างนี้แล้ว ยกเลิกส่ง OUT LAB ไม่ได้",
 OUT_LAB_NOT_MARKED:"ตัวอย่างนี้ไม่ได้ส่ง OUT LAB",
};
type Item={attemptId:string;outcome:'MARKED'|'ALREADY_MARKED'|'REFUSED';code?:string};
export type OutLabSample={attemptId:string;label:string};
/** What the dialog does after ยืนยัน (Owner 2026-12-25): close when every sample was sent; stay open only to list the ones that could not be sent. */
export function outLabOutcome(items:Item[],labels:Map<string,string>):{close:boolean;message:string|null;refused:{label:string;reason:string}[]}{
 const sent=items.filter(i=>i.outcome!=="REFUSED").length,bad=items.filter(i=>i.outcome==="REFUSED");
 const refused=bad.map(i=>({label:labels.get(i.attemptId)??i.attemptId,reason:OUT_LAB_REASON[i.code??""]??i.code??""}));
 if(!bad.length)return {close:true,message:`ส่ง OUT LAB แล้ว ${sent} รายการ`,refused};
 return {close:false,message:sent?`ส่ง OUT LAB แล้ว ${sent} รายการ · ส่งไม่ได้ ${bad.length} รายการ`:null,refused};
}

/** Confirm and send one or many samples to an outside lab. Refused rows are listed with their reason; the rest are sent. */
export function OutLabDialog({samples,onClose,onDone}:{samples:OutLabSample[];onClose:()=>void;onDone:(message:string)=>Promise<void>}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[refused,setRefused]=useState<{label:string;reason:string}[]|null>(null);
 async function send(){
  setBusy(true);setError("");
  try{
   const r=await labApi<{items:Item[]}>("/api/p4/worklist",{action:"markOutLab",attemptIds:samples.map(s=>s.attemptId)});
   const o=outLabOutcome(r.items,new Map(samples.map(s=>[s.attemptId,s.label])));
   if(o.close){await onDone(o.message!);onClose();return;}
   setRefused(o.refused);
   if(o.message)await onDone(o.message);
  }catch(e){setError(failureText(e));}finally{setBusy(false);}
 }
 return <Dialog title="ส่ง OUT LAB" onClose={onClose}>
  {refused?<>
   <p>ส่ง OUT LAB ไม่ได้ {refused.length} รายการ</p>
   <ul>{refused.map((r,i)=><li key={i}><strong>{r.label}</strong> — {r.reason}</li>)}</ul>
   <div className="action-bar"><button className="button" type="button" onClick={onClose}>ปิด</button></div>
  </>:<>
   <p>ยืนยันส่ง OUT LAB {samples.length} รายการ</p>
   {error&&<p role="alert" className="notice">{error}</p>}
   <div className="action-bar"><button className="button" type="button" disabled={busy} onClick={()=>void send()}>ยืนยัน</button><button className="button secondary" type="button" disabled={busy} onClick={onClose}>ยกเลิก</button></div>
  </>}
 </Dialog>;
}

/** "ยกเลิกส่ง OUT LAB": back to the lab task list, only while no result is linked. */
export function CancelOutLabButton({attemptId,onDone}:{attemptId:string;onDone:(message:string)=>Promise<void>|void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 async function cancel(){
  setBusy(true);setError("");
  try{await labApi("/api/p4/worklist",{action:"cancelOutLab",attemptId});await onDone("ยกเลิกส่ง OUT LAB แล้ว ตัวอย่างกลับเข้ารายการงานแล็บ");}
  catch(e){const code=(e as {code?:string}).code;setError(code&&OUT_LAB_REASON[code]?OUT_LAB_REASON[code]:failureText(e));}
  finally{setBusy(false);}
 }
 return <>{<button className="button secondary small" type="button" disabled={busy} onClick={()=>void cancel()}>ยกเลิกส่ง OUT LAB</button>}{error&&<span role="alert" className="notice">{error}</span>}</>;
}
