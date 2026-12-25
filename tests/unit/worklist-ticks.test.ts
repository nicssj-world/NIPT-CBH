import {describe,expect,it} from "vitest";
import {rowTickable,selectAllTickable} from "../../src/components/p4/worklist";

// Owner 2026-12-25: a row whose labels are already printed can be ticked one by one (to send it with ส่ง OUT LAB (n)).
// "เลือกทั้งหมด" still takes only rows not yet printed (Owner 2026-11-11 label workflow); the label dialog starts with unprinted rows ticked.
const row=(prints:number,lnHalos:string|null="2612220001")=>({lnHalos,labels:{prints}});
describe("lab task list ticks",()=>{
 it("every row, a printed one or one without LN Halos too, can be ticked by hand (ส่ง OUT LAB needs no label)",()=>{
  expect(rowTickable()).toBe(true);
 });
 it("select all still takes only rows with LN Halos whose labels are not printed",()=>{
  expect(selectAllTickable(row(0))).toBe(true);
  expect(selectAllTickable(row(1))).toBe(false);
  expect(selectAllTickable(row(0,null))).toBe(false);
 });
});
