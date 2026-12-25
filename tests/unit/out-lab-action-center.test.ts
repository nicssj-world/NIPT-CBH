import {describe,expect,it} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {createElement} from "react";
import {SampleActionCenter,actionCenterBody,presetReason} from "../../src/components/p4/action-center";

// Owner 2026-12-25: ส่ง OUT LAB in the Action Center for a sample on a Task List, QC failed or analysed (not sent).
const subject=(attemptState:string,o:{roundNumber?:number;attemptNumber?:number}={})=>({attemptId:"00000000-0000-4000-8000-000000000001",caseId:"c",roundId:"r",hisLn:"2630970030",roundNumber:o.roundNumber??1,sampleId:"26B261105049-1",attemptState,overallOrdinal:o.attemptNumber??1,attemptNumber:o.attemptNumber??1});
const html=(attemptState:string,outLab=true,o:{roundNumber?:number;attemptNumber?:number}={})=>renderToStaticMarkup(createElement(SampleActionCenter,{subject:subject(attemptState,o),can:{repeat:true,redraw:true,noCall:true,outLab},onClose:()=>{},onDone:()=>{}}));
const radio=(markup:string,value:string)=>markup.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`))![0];

describe("Sample Action Center — ส่ง OUT LAB",()=>{
 it("is offered with the Owner's wording for a sample in a batch, QC failed or analysed",()=>{
  for(const state of ["Assigned","InProgress","QcFailed","AnalysisComplete","FinalQcAccepted"]){
   const m=html(state);
   expect(radio(m,"OUT_LAB")).not.toContain("disabled");
   expect(m).toContain("ส่ง OUT LAB");expect(m).toContain("ส่งตรวจแล็บภายนอก · ใช้ผล PDF ข้างนอก");
  }
 });
 it("stays open after the S1 repeat limit, when Re-Library is closed",()=>{
  const m=html("QcFailed",true,{roundNumber:1,attemptNumber:3});
  expect(radio(m,"RE_LIBRARY")).toContain("disabled");expect(radio(m,"OUT_LAB")).not.toContain("disabled");
 });
 it("is closed without the permission, and for a sample still waiting for a Task List",()=>{
  expect(radio(html("QcFailed",false),"OUT_LAB")).toContain("disabled");
  expect(radio(html("Ready"),"OUT_LAB")).toContain("disabled");
 });
 it("sends the stage and reason like a Re-Library: ABNORMAL_RESULT for an analysed sample, the chosen stage for a live one",()=>{
  expect(actionCenterBody(subject("FinalQcAccepted"),"OUT_LAB","QC1","ABNORMAL_RESULT","")).toEqual({action:"actionCenter",attemptId:subject("x").attemptId,kind:"OUT_LAB",stage:"ABNORMAL_RESULT",reasonCode:"ABNORMAL_RESULT"});
  expect(actionCenterBody(subject("InProgress"),"OUT_LAB","QC2","LIBRARY_FAILURE","")).toMatchObject({kind:"OUT_LAB",stage:"QC2",reasonCode:"LIBRARY_FAILURE"});
  expect(actionCenterBody(subject("QcFailed"),"OUT_LAB","QC1","QC1_LOW","")).not.toHaveProperty("stage");
  expect(presetReason("FinalQcAccepted","OUT_LAB")).toBe("ABNORMAL_RESULT");
 });
});
