"use client";
import {useCallback,useState} from "react";
import type {StockWorkspace} from "../../../packages/stock/rules";
import {stockApi,errorText} from "./stock-api";
import {InventoryView} from "./inventory-view";
import {MovementsView,MODES,type MovementMode} from "./movements-view";
import {MasterDataView} from "./master-data-view";
import {VendorsView} from "./vendors-view";
import {ReceivingView} from "./receiving-view";
import "../shared/console.css";
import "./stock.css";

/** น้ำยาและวัสดุ (Owner 2026-12-01; port of Stock-BM): คลัง, รับ-จ่าย, ข้อมูลหลัก, ผู้ขาย and the printable summary. */
export type StockView="inventory"|"movements"|"receiving"|"master"|"vendors";
const VIEWS:{view:StockView;label:string}[]=[{view:"inventory",label:"คลัง / Inventory"},{view:"movements",label:"รับ-จ่าย / Movements"},{view:"receiving",label:"รับของ / Receiving"},{view:"master",label:"ข้อมูลหลัก / Admin"},{view:"vendors",label:"ผู้ขาย / Vendors"}];

export function StockConsole({initialData,canWrite,initialView,initialMode,initialParams}:{initialData:StockWorkspace;canWrite:boolean;initialView:StockView;initialMode:MovementMode;initialParams:Record<string,string>}){
 const [data,setData]=useState(initialData),[view,setView]=useState<StockView>(initialView),[mode,setMode]=useState<MovementMode>(initialMode);
 const [params,setParams]=useState(initialParams),[notice,setNotice]=useState<{tone:"success"|"danger";text:string}|null>(null);
 const reload=useCallback(async()=>{try{setData(await stockApi<StockWorkspace>("/api/stock"));}catch(e){setNotice({tone:"danger",text:errorText(e,"โหลดข้อมูลคลังไม่สำเร็จ")});}},[]);
 const saved=useCallback(async(text:string)=>{await reload();if(text)setNotice({tone:"success",text});},[reload]);
 const failed=useCallback((text:string)=>setNotice({tone:"danger",text}),[]);
 const sync=(v:StockView,m:MovementMode,p:Record<string,string>)=>{
  const q=new URLSearchParams({view:v,...(v==="movements"?{mode:m}:{}),...Object.fromEntries(Object.entries(p).filter(([,x])=>x))});
  window.history.replaceState(null,"",`/stock?${q}`);
 };
 const open=(v:StockView)=>{setView(v);setNotice(null);setParams({});sync(v,mode,{});};
 const go=(m:string,p:Record<string,string>={})=>{const next=m as MovementMode;setView("movements");setMode(next);setParams(p);setNotice(null);sync("movements",next,p);window.scrollTo({top:0});};
 return <section className="stock-console">
  <header className="stock-console-head">
   <div><h1>น้ำยาและวัสดุ</h1><p className="page-meta">คลังน้ำยา ยอดคงเหลือราย lot และตำแหน่งจัดเก็บ รับเข้า ตัด stock และผู้ขาย</p></div>
   <div className="row"><a className="button" href="/stock/scan">สแกน / Scan</a><a className="button secondary" href="/stock/summary" target="_blank" rel="noopener">รายงานสรุปสถานะคลัง</a></div>
  </header>
  <div className="tabs" role="tablist" aria-label="น้ำยาและวัสดุ">{VIEWS.filter(v=>canWrite||v.view!=="master").map(v=><button key={v.view} type="button" role="tab" className="tab" aria-selected={view===v.view} onClick={()=>open(v.view)}>{v.label}
   {v.view==="inventory"&&data.lowStockItemCount+data.expiredLotCount>0&&<span className="count">{data.lowStockItemCount+data.expiredLotCount}</span>}</button>)}</div>
  {view==="movements"&&<div className="tabs stock-modes" role="tablist" aria-label="ประเภทการเคลื่อนไหว stock">{MODES.filter(m=>canWrite||m.mode==="history").map(m=><button key={m.mode} type="button" role="tab" className="tab" aria-selected={mode===m.mode} onClick={()=>go(m.mode)}>{m.label}</button>)}</div>}
  <div aria-live="polite">{notice&&<p className={notice.tone==="success"?"notice success":"notice"} role={notice.tone==="danger"?"alert":"status"}>{notice.text}</p>}</div>
  {view==="inventory"&&<InventoryView data={data} canWrite={canWrite} reload={reload} go={go} defaultLocationId={params.locationId}/>}
  {view==="movements"&&<MovementsView mode={canWrite?mode:"history"} data={data} canWrite={canWrite} params={params} saved={saved} failed={failed} reload={reload}/>}
  {view==="master"&&canWrite&&<MasterDataView data={data} canWrite={canWrite} saved={saved} failed={failed}/>}
  {view==="receiving"&&<ReceivingView canWrite={canWrite} saved={saved} failed={failed}/>}
  {view==="vendors"&&<VendorsView canWrite={canWrite} saved={saved} failed={failed}/>}
 </section>;
}
