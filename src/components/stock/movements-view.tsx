"use client";
import {useMemo,useState} from "react";
import {formatQuantity,suggestedUsableLot,type StockBalance,type StockItem,type StockLot,type StockLocation,type StockTransaction,type StockWorkspace} from "../../../packages/stock/rules";
import {displayBe} from "../../../packages/domain/thai-date";
import {ThaiDateInput} from "../shared/thai-date-input";
import {stockApi,errorText} from "./stock-api";
import {ExpiryBadge,MovementBadge} from "./stock-badges";
import {TransactionRow} from "./inventory-view";

// Port of Stock-BM components/transaction-view.tsx (modes receive / issue / move / adjust / history, labels kept). Scanning
// comes with the QR round (S3); the search box filters by item code, name and catalog no.
export type MovementMode="receive"|"issue"|"move"|"adjust"|"history";
export const MODES:{mode:MovementMode;label:string}[]=[{mode:"receive",label:"รับเข้า"},{mode:"issue",label:"ตัด Stock"},{mode:"move",label:"ย้ายที่"},{mode:"adjust",label:"ปรับยอด"},{mode:"history",label:"ประวัติ"}];
const TITLE:Record<MovementMode,[string,string]>={
 receive:["รับเข้า / Receive","รับน้ำยาเข้าคลังด้วยหน้าจอมือถือ เลือก item, location, lot และจำนวน"],
 issue:["ตัด Stock / Issue","ตัด stock จาก lot และ location ที่มีของคงเหลือ จะระบุ purpose หรือเว้นว่างก็ได้"],
 move:["ย้ายที่เก็บ / Move","ย้ายยอดคงเหลือระหว่าง location"],
 adjust:["ปรับยอด / Adjust stock","ปรับยอด stock โดยตรง เช่น นับ physical ไม่ตรงระบบ หรือของเสีย"],
 history:["ประวัติ / History","กรองและ export CSV ได้"],
};
type Saved=(text:string)=>Promise<void>;
type Failed=(text:string)=>void;

const filterItems=(items:StockItem[],search:string)=>{const t=search.trim().toLowerCase();return t?items.filter(i=>`${i.itemCode} ${i.name} ${i.catalogNo??""} ${i.categoryName}`.toLowerCase().includes(t)):items;};
/** BM defaultLocationForItem: the item's own preferred location first, otherwise keep the current one. */
const defaultLocationForItem=(item:StockItem,locations:StockLocation[],current:string)=>item.locationIds.find(id=>locations.some(l=>l.id===id))??current;
/** BM preferredBalanceLocationId: a preferred location of the item that holds stock, otherwise the first balance. */
const preferredBalanceLocationId=(item:StockItem|undefined,balances:StockBalance[])=>{const stocked=balances.filter(b=>b.onHand>0);return stocked.find(b=>item?.locationIds.includes(b.locationId))?.locationId??stocked[0]?.locationId??"";};

export function MovementsView({mode,data,canWrite,params,saved,failed,reload}:{mode:MovementMode;data:StockWorkspace;canWrite:boolean;params:Record<string,string>;saved:Saved;failed:Failed;reload:()=>Promise<void>}){
 const activeItems=data.items.filter(i=>i.isActive),activeLocations=data.locations.filter(l=>l.isActive);
 const [title,detail]=TITLE[mode];
 return <div className="stock-view">
  <header className="stock-head"><div><p className="stock-eyebrow">Movements</p><h2>{title}</h2><p className="page-meta">{mode==="history"?`${data.transactions.length} transactions — ${detail}`:detail}</p></div></header>
  {mode!=="history"&&!canWrite&&<p className="notice warning-notice">บัญชีนี้ดูข้อมูลได้อย่างเดียว</p>}
  {canWrite&&mode==="receive"&&<ReceiveForm key={params.itemId??"r"} items={activeItems} locations={activeLocations} defaultItemId={params.itemId} defaultLocationId={params.locationId} saved={saved} failed={failed}/>}
  {canWrite&&mode==="issue"&&<IssueForm key={params.lotId??"i"} items={activeItems} defaultLotId={params.lotId} defaultLocationId={params.locationId} saved={saved} failed={failed}/>}
  {canWrite&&mode==="move"&&<MoveForm key={params.lotId??"m"} items={activeItems} locations={activeLocations} defaultLotId={params.lotId} defaultLocationId={params.locationId} saved={saved} failed={failed}/>}
  {canWrite&&mode==="adjust"&&<AdjustForm items={activeItems} locations={activeLocations} saved={saved} failed={failed}/>}
  {mode==="history"&&<History data={data} reload={reload} failed={failed}/>}
 </div>;
}

function Panel({title,detail,children}:{title:string;detail?:string;children:React.ReactNode}){
 return <fieldset className="stock-panel"><legend>{title}</legend>{detail&&<p className="help">{detail}</p>}{children}</fieldset>;
}
function Choice({selected,title,meta,onClick}:{selected:boolean;title:string;meta?:string;onClick:()=>void}){
 return <button type="button" className={"stock-choice"+(selected?" is-selected":"")} aria-pressed={selected} onClick={onClick}><strong>{title}</strong>{meta&&<span className="help">{meta}</span>}</button>;
}
function LotChoice({lot,unit,selected,onClick,suggested}:{lot:StockLot;unit:string;selected:boolean;onClick:()=>void;suggested:boolean}){
 return <button type="button" className={"stock-choice"+(selected?" is-selected":"")} aria-pressed={selected} onClick={onClick}>
  <span className="row"><strong className="mono">{lot.lotNumber}</strong><ExpiryBadge state={lot.expiryState}/>{suggested&&<span className="badge info">FEFO</span>}</span>
  <span className="help">EXP {displayBe(lot.expiryDate,"-")} · {formatQuantity(lot.totalOnHand)} {unit}</span>
 </button>;
}
function ItemPicker({items,value,onPick,meta}:{items:StockItem[];value:string;onPick:(item:StockItem)=>void;meta:(item:StockItem)=>string}){
 const [search,setSearch]=useState("");const filtered=filterItems(items,search);
 return <>
  <input type="search" value={search} onChange={e=>setSearch(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();if(filtered[0]){onPick(filtered[0]);setSearch("");}}}} placeholder="Scan / search item" aria-label="ค้นหา item"/>
  <div className="stock-choices">{filtered.map(i=><Choice key={i.id} selected={i.id===value} title={`${i.itemCode} · ${i.name}`} meta={meta(i)} onClick={()=>onPick(i)}/>)}{!filtered.length&&<p className="help">ไม่มีรายการ</p>}</div>
 </>;
}

function ReceiveForm({items,locations,defaultItemId,defaultLocationId,saved,failed}:{items:StockItem[];locations:StockLocation[];defaultItemId?:string;defaultLocationId?:string;saved:Saved;failed:Failed}){
 const first=items.find(i=>i.id===defaultItemId);
 const [form,setForm]=useState({itemId:first?.id??"",locationId:first?defaultLocationForItem(first,locations,defaultLocationId??""):defaultLocationId??"",lotNumber:"",expiryDate:"",quantity:"",reference:"",note:""});
 const [busy,setBusy]=useState(false);
 const item=items.find(i=>i.id===form.itemId),location=locations.find(l=>l.id===form.locationId);
 const suggestedLots=useMemo(()=>{if(!item?.trackLot)return [];const term=form.lotNumber.trim().toLowerCase();
  return [...item.lots].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).filter(l=>!term||l.lotNumber.toLowerCase().includes(term)).slice(0,20);},[item,form.lotNumber]);
 const canSave=Boolean(item&&location&&form.quantity&&(!item.trackLot||form.lotNumber.trim())&&(!item.trackExpiry||form.expiryDate));
 const applyLotNumber=(value:string)=>{const m=item?.lots.find(l=>l.lotNumber.toLowerCase()===value.trim().toLowerCase());setForm({...form,lotNumber:value,expiryDate:item?.trackExpiry?m?.expiryDate??"":form.expiryDate});};
 async function submit(e:React.FormEvent){
  e.preventDefault();if(busy||!canSave||!item)return;setBusy(true);
  try{await stockApi("/api/stock/receive","POST",{itemId:form.itemId,locationId:form.locationId,quantity:Number(form.quantity),lotNumber:item.trackLot?form.lotNumber:null,expiryDate:item.trackExpiry?form.expiryDate:null,reference:form.reference||null,note:form.note||null});
   setForm({...form,lotNumber:"",expiryDate:"",quantity:"",reference:"",note:""});await saved("บันทึกรับเข้าแล้ว / Receive saved");}
  catch(err){failed(errorText(err,"บันทึกรับเข้าไม่สำเร็จ"));}finally{setBusy(false);}
 }
 if(!items.length||!locations.length)return <p className="notice warning-notice">ต้องมี item และ location ก่อนรับเข้า stock / Add item and location first.</p>;
 return <form className="stock-form" onSubmit={submit}>
  <Panel title="1. เลือกสินค้า / Select item" detail="สแกนหรือค้นด้วย item code, ชื่อ, catalog, barcode">
   <ItemPicker items={items} value={form.itemId} meta={i=>`${i.categoryName} · ${i.unit}${i.catalogNo?` · ${i.catalogNo}`:""}`} onPick={i=>setForm({...form,itemId:i.id,lotNumber:"",expiryDate:"",locationId:defaultLocationForItem(i,locations,form.locationId)})}/>
  </Panel>
  <Panel title="2. Location" detail={location?`${location.code} · ${location.name}`:"เลือกที่เก็บ"}>
   <div className="stock-choices compact">{locations.map(l=><Choice key={l.id} selected={l.id===form.locationId} title={l.code} meta={l.name} onClick={()=>setForm({...form,locationId:l.id})}/>)}</div>
  </Panel>
  <Panel title="3. Lot และจำนวน / Lot and quantity" detail={item?`${item.itemCode} · ${item.unit}`:"เลือก item ก่อน"}>
   <div className="form-grid">
    {item?.trackLot!==false&&<div className="field"><label htmlFor="stock-r-lot">Lot number</label><input id="stock-r-lot" required={!!item?.trackLot} maxLength={120} value={form.lotNumber} onChange={e=>applyLotNumber(e.target.value)}/></div>}
    {item?.trackExpiry!==false&&<div className="field"><label htmlFor="stock-r-exp">Expiry date</label><ThaiDateInput id="stock-r-exp" required={!!item?.trackExpiry} value={form.expiryDate} onChange={v=>setForm({...form,expiryDate:v})}/></div>}
    <div className="field"><label htmlFor="stock-r-qty">จำนวน / Quantity{item?` (${item.unit})`:""}</label><input id="stock-r-qty" required type="number" inputMode="decimal" min="0.001" step="0.001" value={form.quantity} onChange={e=>setForm({...form,quantity:e.target.value})}/></div>
   </div>
   {suggestedLots.length>0&&<><p className="help">เลือก lot ที่เคยรับเข้า / Pick previous lot</p><div className="stock-choices compact">{suggestedLots.map(l=><Choice key={l.id} selected={l.lotNumber===form.lotNumber} title={l.lotNumber} meta={`EXP ${displayBe(l.expiryDate,"-")}`} onClick={()=>setForm({...form,lotNumber:l.lotNumber,expiryDate:item?.trackExpiry?l.expiryDate??"":form.expiryDate})}/>)}</div></>}
  </Panel>
  <Panel title="4. รายละเอียดเพิ่ม / Details">
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-r-ref">Reference</label><input id="stock-r-ref" maxLength={200} value={form.reference} onChange={e=>setForm({...form,reference:e.target.value})}/></div>
    <div className="field"><label htmlFor="stock-r-note">Note</label><input id="stock-r-note" maxLength={1000} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></div>
   </div>
  </Panel>
  <div className="row stock-actionbar"><p className="help"><strong>Receive</strong> {item?`${item.itemCode} · ${item.trackLot?form.lotNumber||"No lot":"NO-LOT"} · ${location?.code??"-"} · ${form.quantity||"0"} ${item.unit}`:"No item"}</p><button className="button" disabled={busy||!canSave}>{busy?"Saving...":"Save"}</button></div>
 </form>;
}

function IssueForm({items,defaultLotId,defaultLocationId,saved,failed}:{items:StockItem[];defaultLotId?:string;defaultLocationId?:string;saved:Saved;failed:Failed}){
 const stocked=items.filter(i=>i.lots.some(l=>l.balances.some(b=>b.onHand>0)));
 const firstItem=stocked[0];
 const firstLot=stocked.flatMap(i=>i.lots).find(l=>l.id===defaultLotId)??suggestedUsableLot(firstItem?.lots??[])??firstItem?.lots.find(l=>l.totalOnHand>0);
 const firstQtyItem=stocked.find(i=>i.id===firstLot?.itemId)??firstItem;
 const [form,setForm]=useState({itemId:firstLot?.itemId??firstItem?.id??"",lotId:firstLot?.id??"",locationId:defaultLocationId||(firstLot?preferredBalanceLocationId(firstQtyItem,firstLot.balances):""),
  quantity:firstQtyItem?.defaultIssueQty!=null?String(firstQtyItem.defaultIssueQty):"",purpose:"",reference:"",note:"",overrideReason:""});
 const [busy,setBusy]=useState(false),[showDetails,setShowDetails]=useState(false);
 const item=stocked.find(i=>i.id===form.itemId);
 const lots=item?.lots.filter(l=>l.balances.some(b=>b.onHand>0))??[],lot=lots.find(l=>l.id===form.lotId);
 const balances=lot?.balances.filter(b=>b.onHand>0)??[],balance=balances.find(b=>b.locationId===form.locationId);
 const suggested=item?suggestedUsableLot(item.lots):null;
 const canSave=Boolean(lot&&balance&&form.quantity);
 const selectItem=(next:StockItem)=>{const nextLot=suggestedUsableLot(next.lots)??next.lots.find(l=>l.totalOnHand>0);
  setForm({...form,itemId:next.id,lotId:nextLot?.id??"",locationId:nextLot?preferredBalanceLocationId(next,nextLot.balances):"",quantity:next.defaultIssueQty!=null?String(next.defaultIssueQty):"",overrideReason:""});};
 async function submit(e:React.FormEvent){
  e.preventDefault();if(busy||!lot||!balance||!canSave)return;
  if(lot.expiryState==="expired"&&!window.confirm(`Lot ${lot.lotNumber} หมดอายุแล้ว ยืนยันการตัด stock?`))return;
  setBusy(true);
  try{await stockApi("/api/stock/issue","POST",{lotId:form.lotId,locationId:form.locationId,quantity:Number(form.quantity),purpose:form.purpose.trim()||null,reference:form.reference||null,note:form.note||null,overrideReason:form.overrideReason||null,expiredConfirmed:lot.expiryState==="expired"});
   setForm({...form,quantity:"",purpose:"",reference:"",note:"",overrideReason:""});await saved("ตัด stock แล้ว / Issue saved");}
  catch(err){const text=errorText(err,"ตัด stock ไม่สำเร็จ");if(/FEFO/.test(text))setShowDetails(true);failed(text);}finally{setBusy(false);}
 }
 if(!stocked.length)return <p className="notice warning-notice">ยังไม่มี stock สำหรับตัดออก / No stock on hand.</p>;
 return <form className="stock-form" onSubmit={submit}>
  <Panel title="1. เลือกสินค้า / Select item" detail="สแกนหรือค้น item ที่ต้องการตัด stock">
   <ItemPicker items={stocked} value={form.itemId} meta={i=>`${formatQuantity(i.totalOnHand)} ${i.unit} on hand`} onPick={selectItem}/>
  </Panel>
  <Panel title="2. เลือก Lot / Select lot" detail="เรียงตาม FEFO ในข้อมูลเดิม">
   <div className="stock-choices">{lots.map(l=><LotChoice key={l.id} lot={l} unit={item?.unit??""} suggested={l.id===suggested?.id} selected={l.id===form.lotId} onClick={()=>setForm({...form,lotId:l.id,locationId:preferredBalanceLocationId(item,l.balances),overrideReason:""})}/>)}</div>
  </Panel>
  <Panel title="3. Location" detail={balance?`${balance.locationCode} · ${formatQuantity(balance.onHand)} ${item?.unit}`:"เลือก location"}>
   <div className="stock-choices compact">{balances.map(b=><Choice key={b.locationId} selected={b.locationId===form.locationId} title={b.locationCode} meta={`${b.locationName} · ${formatQuantity(b.onHand)} ${item?.unit??""}`} onClick={()=>setForm({...form,locationId:b.locationId})}/>)}</div>
  </Panel>
  <Panel title="4. จำนวนและเหตุผล / Quantity and purpose" detail={balance?`สูงสุด ${formatQuantity(balance.onHand)} ${item?.unit} · purpose ไม่บังคับ`:"เลือก lot/location ก่อน"}>
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-i-qty">Quantity{item?` (${item.unit})`:""}</label><input id="stock-i-qty" required type="number" inputMode="decimal" min="0.001" max={balance?.onHand} step="0.001" value={form.quantity} onChange={e=>setForm({...form,quantity:e.target.value})}/></div>
    <div className="field"><label htmlFor="stock-i-purpose">Purpose (optional)</label><input id="stock-i-purpose" maxLength={200} value={form.purpose} onChange={e=>setForm({...form,purpose:e.target.value})} placeholder="เว้นว่างได้ เช่น NIPT run, QC, validation"/></div>
   </div>
   <button type="button" className="button secondary small" onClick={()=>setShowDetails(v=>!v)}>{showDetails?"Hide details":"More details"}</button>
   {showDetails&&<div className="form-grid">
    <div className="field"><label htmlFor="stock-i-ref">Reference</label><input id="stock-i-ref" maxLength={200} value={form.reference} onChange={e=>setForm({...form,reference:e.target.value})}/></div>
    <div className="field"><label htmlFor="stock-i-override">FEFO override reason</label><input id="stock-i-override" maxLength={500} value={form.overrideReason} onChange={e=>setForm({...form,overrideReason:e.target.value})}/></div>
    <div className="field stock-wide"><label htmlFor="stock-i-note">Note</label><textarea id="stock-i-note" rows={3} maxLength={1000} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></div>
   </div>}
   {lot?.expiryState==="expired"&&<p className="notice">Lot นี้หมดอายุแล้ว / Expired lot</p>}
  </Panel>
  <div className="row stock-actionbar"><p className="help"><strong>Issue</strong> {item?`${item.itemCode} · ${lot?.lotNumber??"No lot"} · ${balance?.locationCode??"-"} · ${form.quantity||"0"} ${item.unit}`:"No item"}</p><button className="button" disabled={busy||!canSave}>{busy?"Saving...":"Save"}</button></div>
 </form>;
}

function MoveForm({items,locations,defaultLotId,defaultLocationId,saved,failed}:{items:StockItem[];locations:StockLocation[];defaultLotId?:string;defaultLocationId?:string;saved:Saved;failed:Failed}){
 const stocked=items.filter(i=>i.lots.some(l=>l.balances.some(b=>b.onHand>0)));
 const firstLot=stocked.flatMap(i=>i.lots).find(l=>l.id===defaultLotId)??stocked[0]?.lots.find(l=>l.totalOnHand>0);
 const [form,setForm]=useState({itemId:firstLot?.itemId??stocked[0]?.id??"",lotId:firstLot?.id??"",fromLocationId:defaultLocationId||firstLot?.balances[0]?.locationId||"",toLocationId:"",quantity:"",reference:"",note:""});
 const [busy,setBusy]=useState(false);
 const item=stocked.find(i=>i.id===form.itemId),lots=item?.lots.filter(l=>l.balances.some(b=>b.onHand>0))??[],lot=lots.find(l=>l.id===form.lotId);
 const fromBalances=lot?.balances.filter(b=>b.onHand>0)??[],fromBalance=fromBalances.find(b=>b.locationId===form.fromLocationId);
 const destinations=locations.filter(l=>l.id!==form.fromLocationId);
 async function submit(e:React.FormEvent){
  e.preventDefault();setBusy(true);
  try{await stockApi("/api/stock/move","POST",{lotId:form.lotId,fromLocationId:form.fromLocationId,toLocationId:form.toLocationId,quantity:Number(form.quantity),reference:form.reference||null,note:form.note||null});
   setForm({...form,quantity:"",reference:"",note:""});await saved("บันทึกย้ายที่เก็บแล้ว / Move saved");}
  catch(err){failed(errorText(err,"บันทึกย้ายที่เก็บไม่สำเร็จ"));}finally{setBusy(false);}
 }
 if(!stocked.length)return <p className="notice warning-notice">ยังไม่มี stock สำหรับตัดออก / No stock on hand.</p>;
 return <form className="stock-form" onSubmit={submit}>
  <Panel title="1. เลือกสินค้า / Select item">
   <ItemPicker items={stocked} value={form.itemId} meta={i=>`${formatQuantity(i.totalOnHand)} ${i.unit} on hand`} onPick={i=>{const l=i.lots.find(x=>x.totalOnHand>0);setForm({...form,itemId:i.id,lotId:l?.id??"",fromLocationId:l?.balances.find(b=>b.onHand>0)?.locationId??"",toLocationId:""});}}/>
  </Panel>
  <Panel title="2. เลือก Lot / Select lot">
   <div className="stock-choices">{lots.map(l=><LotChoice key={l.id} lot={l} unit={item?.unit??""} suggested={false} selected={l.id===form.lotId} onClick={()=>setForm({...form,lotId:l.id,fromLocationId:l.balances.find(b=>b.onHand>0)?.locationId??"",toLocationId:""})}/>)}{!lots.length&&<p className="help">ไม่มี lot</p>}</div>
  </Panel>
  <Panel title="3. Location">
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-m-from">จาก / From</label><select id="stock-m-from" required value={form.fromLocationId} onChange={e=>setForm({...form,fromLocationId:e.target.value,toLocationId:e.target.value===form.toLocationId?"":form.toLocationId})}>{fromBalances.map(b=><option key={b.locationId} value={b.locationId}>{b.locationCode} · {b.locationName} · {formatQuantity(b.onHand)} {item?.unit}</option>)}</select></div>
    <div className="field"><label htmlFor="stock-m-to">ไป / To</label><select id="stock-m-to" required value={form.toLocationId} onChange={e=>setForm({...form,toLocationId:e.target.value})}><option value="">เลือก destination</option>{destinations.map(l=><option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}</select></div>
   </div>
  </Panel>
  <Panel title="4. รายละเอียดเพิ่ม / Details">
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-m-qty">จำนวน / Quantity{item?` (${item.unit})`:""}</label><input id="stock-m-qty" required type="number" inputMode="decimal" min="0.001" max={fromBalance?.onHand} step="0.001" value={form.quantity} onChange={e=>setForm({...form,quantity:e.target.value})}/></div>
    <div className="field"><label htmlFor="stock-m-ref">Reference</label><input id="stock-m-ref" maxLength={200} value={form.reference} onChange={e=>setForm({...form,reference:e.target.value})}/></div>
    <div className="field stock-wide"><label htmlFor="stock-m-note">หมายเหตุ / Note</label><input id="stock-m-note" maxLength={1000} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></div>
   </div>
  </Panel>
  <div className="row stock-actionbar"><span/><button className="button" disabled={busy||!lot||!fromBalance||!form.toLocationId||!form.quantity}>{busy?"Saving...":"บันทึก / Save"}</button></div>
 </form>;
}

function AdjustForm({items,locations,saved,failed}:{items:StockItem[];locations:StockLocation[];saved:Saved;failed:Failed}){
 const [form,setForm]=useState({itemId:"",lotId:"",locationId:"",quantity:"",reference:"",note:""});
 const [busy,setBusy]=useState(false);
 const item=items.find(i=>i.id===form.itemId),lot=item?.lots.find(l=>l.id===form.lotId);
 const currentBalance=lot?.balances.find(b=>b.locationId===form.locationId)?.onHand??0;
 const qty=Number(form.quantity),hasValidQuantity=form.quantity.trim()!==""&&Number.isFinite(qty)&&qty!==0,newBalance=currentBalance+(hasValidQuantity?qty:0);
 async function submit(e:React.FormEvent){
  e.preventDefault();if(busy||!lot||!form.locationId||!hasValidQuantity||!form.note.trim())return;
  if(newBalance<0&&!window.confirm(`ยอดจะติดลบ (${formatQuantity(newBalance)} ${item?.unit??""}) ยืนยันการปรับ?`))return;
  setBusy(true);
  try{await stockApi("/api/stock/adjust","POST",{lotId:form.lotId,locationId:form.locationId,quantity:qty,reference:form.reference||null,note:form.note});
   setForm({...form,quantity:"",reference:"",note:""});await saved("ปรับยอดแล้ว / Adjustment saved");}
  catch(err){failed(errorText(err,"ปรับยอดไม่สำเร็จ"));}finally{setBusy(false);}
 }
 return <form className="stock-form" onSubmit={submit}>
  <Panel title="1. เลือกสินค้า / Select item">
   <ItemPicker items={items} value={form.itemId} meta={i=>`${i.categoryName} · ${formatQuantity(i.totalOnHand)} ${i.unit} on hand`} onPick={i=>setForm({...form,itemId:i.id,lotId:i.lots[0]?.id??"",locationId:i.lots[0]?.balances[0]?.locationId??i.locationIds[0]??""})}/>
  </Panel>
  <Panel title="2. เลือก Lot / Select lot">
   {item&&!item.lots.length?<p className="help">ยังไม่มี lot — รับเข้าก่อนจึงจะปรับยอดได้</p>:<div className="stock-choices">{item?.lots.map(l=><LotChoice key={l.id} lot={l} unit={item.unit} suggested={false} selected={l.id===form.lotId} onClick={()=>setForm({...form,lotId:l.id,locationId:l.balances[0]?.locationId??form.locationId})}/>)}</div>}
  </Panel>
  <Panel title="3. Location และจำนวน / Location and quantity" detail={`ยอดปัจจุบัน: ${formatQuantity(currentBalance)} ${item?.unit??""}`}>
   <div className="stock-choices compact">{locations.map(l=>{const bal=lot?.balances.find(b=>b.locationId===l.id)?.onHand??0;return <Choice key={l.id} selected={l.id===form.locationId} title={l.code} meta={`${l.name} · ${formatQuantity(bal)} ${item?.unit??""}`} onClick={()=>setForm({...form,locationId:l.id})}/>;})}</div>
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-a-qty">Adjustment</label><input id="stock-a-qty" required type="number" inputMode="decimal" step="0.001" value={form.quantity} onChange={e=>setForm({...form,quantity:e.target.value})} placeholder="+10 หรือ -5"/></div>
    <div className="field"><span className="label">ยอดใหม่ (preview)</span><p className={"stock-preview num"+(newBalance<0?" stock-low":"")}>{hasValidQuantity?`${formatQuantity(newBalance)} ${item?.unit??""}`:"—"}</p></div>
   </div>
  </Panel>
  <Panel title="4. เหตุผล / Reason (จำเป็น)">
   <div className="form-grid">
    <div className="field stock-wide"><label htmlFor="stock-a-note">Note (จำเป็น)</label><textarea id="stock-a-note" required rows={3} maxLength={1000} value={form.note} onChange={e=>setForm({...form,note:e.target.value})} placeholder="เช่น นับ physical ได้ 48 ชิ้น ระบบแสดง 50 / ของเสียระหว่างเก็บ 2 ชิ้น"/></div>
    <div className="field"><label htmlFor="stock-a-ref">Reference</label><input id="stock-a-ref" maxLength={200} value={form.reference} onChange={e=>setForm({...form,reference:e.target.value})}/></div>
   </div>
  </Panel>
  <div className="row stock-actionbar"><p className="help"><strong>ตรวจสอบก่อนบันทึก</strong> {hasValidQuantity&&item?`${item.itemCode} · ${qty>0?"+":""}${form.quantity} ${item.unit}`:"กรอกข้อมูลให้ครบ"}</p><button className="button" disabled={busy||!lot||!form.locationId||!hasValidQuantity||!form.note.trim()}>{busy?"Saving...":"บันทึก / Save"}</button></div>
 </form>;
}

function History({data,reload,failed}:{data:StockWorkspace;reload:()=>Promise<void>;failed:Failed}){
 const [q,setQ]=useState(""),[type,setType]=useState("all"),[page,setPage]=useState(1);
 const rows=useMemo(()=>{const t=q.trim().toLowerCase();return data.transactions.filter(tx=>(type==="all"||tx.transactionType===type)&&(!t||[tx.purpose,tx.reference,tx.note,...tx.lines.flatMap(l=>[l.itemCode,l.itemName,l.lotNumber,l.locationCode])].some(v=>v?.toLowerCase().includes(t))));},[data.transactions,q,type]);
 const pageCount=Math.max(1,Math.ceil(rows.length/20)),current=Math.min(page,pageCount);
 async function reverse(t:StockTransaction){
  const reason=window.prompt(`Reverse ${t.transactionType}?\nกรอกเหตุผล:`);if(!reason?.trim())return;
  try{await stockApi(`/api/stock/transactions/${t.id}/reverse`,"POST",{reason});await reload();}catch(e){failed(errorText(e,"Reverse ไม่สำเร็จ"));}
 }
 return <section className="stock-history">
  <div className="stock-filters">
   <input type="search" value={q} onChange={e=>{setQ(e.target.value);setPage(1);}} placeholder="ค้น item, lot, purpose, reference" aria-label="ค้นหา"/>
   <select value={type} onChange={e=>{setType(e.target.value);setPage(1);}} aria-label="ประเภทการเคลื่อนไหว stock"><option value="all">All types</option>{(["receive","issue","move","adjustment","reversal"] as const).map(t=><option key={t} value={t}>{t}</option>)}</select>
   <div className="row stock-export"><a className="button secondary small" href="/api/stock/export?report=movements">Export movements</a></div>
  </div>
  <div className="row stock-legend">{(["receive","issue","move","adjustment","reversal"] as const).map(t=><MovementBadge key={t} type={t}/>)}</div>
  {rows.slice((current-1)*20,current*20).map(t=><TransactionRow key={t.id} transaction={t} onReverse={()=>void reverse(t)}/>)}
  {!rows.length&&<p className="help stock-empty">ไม่มีรายการ</p>}
  {pageCount>1&&<div className="row stock-pager"><button type="button" className="button secondary small" disabled={current<=1} onClick={()=>setPage(current-1)}>ก่อนหน้า</button><span className="num">{current} / {pageCount}</span><button type="button" className="button secondary small" disabled={current>=pageCount} onClick={()=>setPage(current+1)}>ถัดไป</button></div>}
 </section>;
}
