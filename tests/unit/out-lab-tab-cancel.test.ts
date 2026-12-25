import {describe,expect,it} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {createElement} from "react";
import {RowActions} from "../../src/components/p4/worklist";

// Owner 2026-12-25: rows on the ส่ง OUT LAB tab have "ยกเลิกส่ง OUT LAB", same as the case page (batch.assign users only).
const can=(assign:boolean)=>({labels:true,assign,receive:true,repeat:true,redraw:true,redrawCancel:true,hold:true,noCall:true});
const row=(attemptState:string)=>({attemptId:"00000000-0000-4000-8000-000000000001",attemptState,lnHalos:"2612220001",urgent:false,hold:false,outcomeStatus:null}) as unknown as Parameters<typeof RowActions>[0]["a"];
const html=(state:string,assign=true)=>renderToStaticMarkup(createElement(RowActions,{a:row(state),can:can(assign),open:()=>{},done:async()=>{}}));
describe("ส่ง OUT LAB tab row",()=>{
 it("a sample sent to an outside lab has ยกเลิกส่ง OUT LAB",()=>{expect(html("SentOutLab")).toContain("ยกเลิกส่ง OUT LAB");});
 it("not without the permission",()=>{expect(html("SentOutLab",false)).not.toContain("ยกเลิกส่ง OUT LAB");});
 it("not on other rows",()=>{for(const s of ["Ready","Assigned","Final"])expect(html(s)).not.toContain("ยกเลิกส่ง OUT LAB");});
});
