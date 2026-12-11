import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {renderToStaticMarkup} from "react-dom/server";
import {createElement} from "react";
import {ResultNotePopup,noteGateOpen} from "../../src/components/p5/result-note";

// หมายเหตุผลตรวจ (Owner 2026-12-11): ANC sees the Lab's note in a popup before the result, every time, like ลงผลสปสช.
const note={body:"SYNTHETIC กรุณาโทรแจ้งห้องปฏิบัติการ\nก่อนแจ้งผล",at:"2026-12-11T03:00:00.000Z",by:"SYNTHETIC LAB"};
describe("หมายเหตุผลตรวจ — popup before the result",()=>{
 it("shows the note, who saved it, and the two choices",()=>{
  const m=renderToStaticMarkup(createElement(ResultNotePopup,{note,ln:"2630970030",onCancel:()=>{},onProceed:()=>{}}));
  expect(m).toContain("หมายเหตุจากห้องปฏิบัติการ");expect(m).toContain("SYNTHETIC กรุณาโทรแจ้งห้องปฏิบัติการ\nก่อนแจ้งผล");
  expect(m).toContain("บันทึกโดย SYNTHETIC LAB");
  expect(m).toContain(">ยกเลิก<");expect(m).toContain(">รับทราบ เปิดผลตรวจ<");
 });
 it("opens only for ANC, only when the current result has a note, until acknowledged in this view",()=>{
  const round={result:{id:"r"},note};
  expect(noteGateOpen({notePopup:true},round,false)).toBe(true);
  expect(noteGateOpen({notePopup:true},round,true)).toBe(false);
  expect(noteGateOpen({notePopup:false},round,false)).toBe(false);      // Lab: note under the result, no popup
  expect(noteGateOpen({notePopup:true},{result:{id:"r"},note:null},false)).toBe(false);
  expect(noteGateOpen({notePopup:true},{result:null,note},false)).toBe(false);
 });
 it("the result card is rendered only after the gate; cancel closes the ดูผลตรวจ dialog",()=>{
  const src=readFileSync("src/components/p5/anc-results.tsx","utf8");
  expect(src).toContain("{noteGateOpen(d,current,noteAck)&&current.note?<>");
  expect(src).toContain("onCancel={()=>{setNotePopupOpen(false);onNoteCancel?.();}} onProceed={()=>setNoteAck(true)}");
  expect(src.indexOf("noteGateOpen(d,current,noteAck)")).toBeLessThan(src.indexOf("<ResultCard r={current.result}"));
  expect(readFileSync("src/components/p5/result-popup.tsx","utf8")).toContain("onNoteCancel={()=>setOpen(false)}");
 });
});
