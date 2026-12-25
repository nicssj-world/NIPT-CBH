import {describe,expect,it} from "vitest";
import {outLabOutcome} from "../../src/components/p4/out-lab";

// Owner 2026-12-25: after ยืนยัน the dialog closes when every sample was sent; it stays open only to list the samples that could not be sent.
const labels=new Map([["a","2612220001"],["b","2612220002"]]);
describe("ส่ง OUT LAB dialog outcome",()=>{
 it("every sample sent (or already sent): close, with the count",()=>{
  expect(outLabOutcome([{attemptId:"a",outcome:"MARKED"},{attemptId:"b",outcome:"ALREADY_MARKED"}],labels)).toEqual({close:true,message:"ส่ง OUT LAB แล้ว 2 รายการ",refused:[]});
 });
 it("some refused: stay open listing them with the reason, and report what was sent",()=>{
  expect(outLabOutcome([{attemptId:"a",outcome:"MARKED"},{attemptId:"b",outcome:"REFUSED",code:"OUT_LAB_EQA"}],labels)).toEqual({close:false,message:"ส่ง OUT LAB แล้ว 1 รายการ · ส่งไม่ได้ 1 รายการ",refused:[{label:"2612220002",reason:"ตัวอย่าง EQA ส่ง OUT LAB ไม่ได้"}]});
 });
 it("all refused: stay open, nothing to report",()=>{
  expect(outLabOutcome([{attemptId:"a",outcome:"REFUSED",code:"OUT_LAB_NOT_READY"}],labels)).toMatchObject({close:false,message:null});
 });
});
