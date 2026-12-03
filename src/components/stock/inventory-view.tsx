"use client";
import {useMemo,useState} from "react";
import {formatQuantity,type StockItem,type StockLot,type StockTransaction,type StockWorkspace} from "../../../packages/stock/rules";
import {displayBe,displayBeDateTime} from "../../../packages/domain/thai-date";
import {ThaiDateInput} from "../shared/thai-date-input";
import {stockApi,stockPhotoUrl,errorText} from "./stock-api";
import {StockPhotoGallery} from "./stock-photos";
import {BoxLabelDialog} from "./box-label-dialog";
import {ExpiryBadge,MovementBadge,ItemStatus,Metric} from "./stock-badges";

// Port of Stock-BM components/inventory-view.tsx (labels kept). Lot QR / label printing come with the QR round (S3).
const PAGE=8;
const isVisibleLot=(lot:StockLot)=>!(lot.totalOnHand===0&&lot.expiryState==="expired");
type Notice={tone:"success"|"danger";text:string}|null;

export function InventoryView({data,canWrite,reload,go,defaultLocationId}:{data:StockWorkspace;canWrite:boolean;reload:()=>Promise<void>;go:(mode:string,params?:Record<string,string>)=>void;defaultLocationId?:string}){
 const [selectedItemId,setSelectedItemId]=useState(data.items[0]?.id??"");
 const [q,setQ]=useState(""),[status,setStatus]=useState("all"),[page,setPage]=useState(1);
 const [locationFilter,setLocationFilter]=useState(defaultLocationId&&data.locations.some(l=>l.id===defaultLocationId)?defaultLocationId:"all");
 const [vendorFilter,setVendorFilter]=useState("all");
 const [notice,setNotice]=useState<Notice>(null),[boxLabels,setBoxLabels]=useState(false);
 const [editLot,setEditLot]=useState<{item:StockItem;lot:StockLot}|null>(null),[discardLot,setDiscardLot]=useState<{item:StockItem;lot:StockLot}|null>(null);

 const visibleItems=useMemo(()=>{const term=q.trim().toLowerCase();return data.items.filter(item=>{
  const matches=!term||`${item.itemCode} ${item.name} ${item.categoryName}`.toLowerCase().includes(term);
  const statusOk=(status==="all"&&item.isActive)||(status==="low"&&item.isLowStock)||(status==="expiring"&&item.lots.some(l=>l.totalOnHand>0&&l.expiryState==="expiring"))||(status==="expired"&&item.lots.some(l=>l.totalOnHand>0&&l.expiryState==="expired"));
  const locationOk=locationFilter==="all"||item.lots.some(l=>l.balances.some(b=>b.locationId===locationFilter&&b.onHand>0));
  const vendorOk=vendorFilter==="all"||item.vendorIds.includes(vendorFilter);
  return matches&&statusOk&&locationOk&&vendorOk;});},[data.items,locationFilter,q,status,vendorFilter]);
 const pageCount=Math.max(1,Math.ceil(visibleItems.length/PAGE)),current=Math.min(page,pageCount);
 const pagedItems=visibleItems.slice((current-1)*PAGE,current*PAGE);
 const selectedItem=visibleItems.find(i=>i.id===selectedItemId)??visibleItems[0]??null;
 const itemTransactions=selectedItem?data.transactions.filter(t=>t.lines.some(l=>l.itemId===selectedItem.id)):[];
 const filterByStatus=(next:string)=>{setStatus(next);setPage(1);};
 const exportHref=(report:"balances"|"movements")=>`/api/stock/export?report=${report}${vendorFilter==="all"?"":`&vendorId=${encodeURIComponent(vendorFilter)}`}`;

 async function reverse(t:StockTransaction){
  const reason=window.prompt(`Reverse ${t.transactionType}?\nกรอกเหตุผล:`);
  if(!reason?.trim())return;
  try{await stockApi(`/api/stock/transactions/${t.id}/reverse`,"POST",{reason});await reload();setNotice({tone:"success",text:"Reverse transaction แล้ว"});}
  catch(e){setNotice({tone:"danger",text:errorText(e,"Reverse ไม่สำเร็จ")});}
 }

 return <div className="stock-view">
  <header className="stock-head">
   <div><p className="stock-eyebrow">Stock control / live balance</p><h2>คลังน้ำยา / Inventory</h2><p className="page-meta">ควบคุมยอดคงเหลือราย item, lot และ location พร้อม action ที่ต้องทำทันที</p></div>
   {canWrite&&<div className="row"><button type="button" className="button" onClick={()=>go("receive")}>รับเข้า</button><button type="button" className="button secondary" onClick={()=>go("issue")}>ตัด stock</button><button type="button" className="button secondary" onClick={()=>setBoxLabels(true)}>พิมพ์ฉลากกล่อง</button></div>}
  </header>
  {boxLabels&&<BoxLabelDialog onClose={()=>setBoxLabels(false)}/>}
  <div className="stock-metrics">
   <Metric label="Active items" value={data.activeItemCount} detail="รายการที่เปิดใช้งาน" tone="neutral" active={status==="all"} onClick={()=>filterByStatus("all")}/>
   <Metric label="Low stock" value={data.lowStockItemCount} detail="ต่ำกว่าขั้นต่ำ" tone={data.lowStockItemCount?"danger":"ok"} active={status==="low"} onClick={()=>filterByStatus("low")}/>
   <Metric label="Expiring" value={data.expiringLotCount} detail="lot ใกล้หมดอายุ" tone={data.expiringLotCount?"warning":"ok"} active={status==="expiring"} onClick={()=>filterByStatus("expiring")}/>
   <Metric label="Expired" value={data.expiredLotCount} detail="lot หมดอายุคงเหลือ" tone={data.expiredLotCount?"danger":"ok"} active={status==="expired"} onClick={()=>filterByStatus("expired")}/>
  </div>
  {notice&&<p className={notice.tone==="success"?"notice success":"notice"} role={notice.tone==="danger"?"alert":"status"}>{notice.text}</p>}
  <div className="stock-filters">
   <input type="search" value={q} onChange={e=>{setQ(e.target.value);setPage(1);}} placeholder="ค้นหา item code, ชื่อ, หมวดหมู่" aria-label="ค้นหา"/>
   <select value={status} onChange={e=>filterByStatus(e.target.value)} aria-label="Status"><option value="all">All status</option><option value="low">Low stock</option><option value="expiring">Expiring</option><option value="expired">Expired</option></select>
   <select value={vendorFilter} onChange={e=>{setVendorFilter(e.target.value);setPage(1);}} aria-label="Vendor"><option value="all">ทุก Vendor</option>{data.vendorOptions.map(v=><option key={v.id} value={v.id}>{v.code} · {v.name}{v.isActive?"":" (inactive)"}</option>)}</select>
   <select value={locationFilter} onChange={e=>{setLocationFilter(e.target.value);setPage(1);}} aria-label="Location"><option value="all">All locations</option>{data.locations.map(l=><option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}</select>
   <div className="row stock-export"><a className="button secondary small" href={exportHref("balances")}>Export balances</a><a className="button secondary small" href={exportHref("movements")}>Export movements</a></div>
  </div>
  <div className="stock-split">
   <div className="stock-navigator">
    <p className="stock-panel-title"><span>Inventory navigator</span><strong>{visibleItems.length} items</strong><span className="help">หน้า {current}/{pageCount}</span></p>
    <div className="table-scroll"><table className="data-table stock-table">
     <thead><tr><th>Item</th><th className="num">On hand</th><th className="num">Usable</th><th>Minimum</th><th>Status</th></tr></thead>
     <tbody>{pagedItems.map(item=><tr key={item.id} className={selectedItem?.id===item.id?"is-selected":""} onClick={()=>setSelectedItemId(item.id)}>
      <td><button type="button" className="stock-item-cell" onClick={()=>setSelectedItemId(item.id)} aria-pressed={selectedItem?.id===item.id}>
       <Thumb id={item.primaryPhotoId} className="stock-item-thumb" alt=""/>
       <span><span className="mono stock-code">{item.itemCode}</span><span className="stock-name">{item.name}</span><span className="help">{item.categoryName}{item.isActive?"":" · INACTIVE"}</span></span></button></td>
      <td className="num">{formatQuantity(item.totalOnHand)}</td>
      <td className={"num "+(item.isLowStock?"stock-low":"stock-good")}>{formatQuantity(item.usableOnHand)}</td>
      <td className="help">{formatQuantity(item.minimumStock)} {item.unit}</td>
      <td><ItemStatus item={item}/></td>
     </tr>)}</tbody>
    </table></div>
    {!visibleItems.length&&<p className="help stock-empty">ไม่พบรายการ</p>}
    {pageCount>1&&<div className="row stock-pager"><button type="button" className="button secondary small" disabled={current<=1} onClick={()=>setPage(current-1)}>ก่อนหน้า</button><span className="num">{current} / {pageCount}</span><button type="button" className="button secondary small" disabled={current>=pageCount} onClick={()=>setPage(current+1)}>ถัดไป</button></div>}
   </div>
   <StockDetail item={selectedItem} transactions={itemTransactions} canWrite={canWrite} onReverse={reverse} go={go} onEditLot={(item,lot)=>setEditLot({item,lot})} onDiscard={(item,lot)=>setDiscardLot({item,lot})} reload={reload}/>
  </div>
  {editLot&&<LotEditDialog item={editLot.item} lot={editLot.lot} onClose={()=>setEditLot(null)} onSaved={async()=>{setEditLot(null);await reload();setNotice({tone:"success",text:"แก้ไข Lot และวันหมดอายุทั้งระบบแล้ว"});}}/>}
  {discardLot&&<DiscardExpiredDialog item={discardLot.item} lot={discardLot.lot} onClose={()=>setDiscardLot(null)} onDone={async text=>{setDiscardLot(null);await reload();setNotice({tone:"success",text});}}/>}
 </div>;
}

function StockDetail({item,transactions,canWrite,onReverse,go,onEditLot,onDiscard,reload}:{item:StockItem|null;transactions:StockTransaction[];canWrite:boolean;onReverse:(t:StockTransaction)=>void;go:(mode:string,params?:Record<string,string>)=>void;onEditLot:(item:StockItem,lot:StockLot)=>void;onDiscard:(item:StockItem,lot:StockLot)=>void;reload:()=>Promise<void>}){
 const [tab,setTab]=useState<"lots"|"movements"|"info"|"photos">("lots");
 const [page,setPage]=useState(1);
 if(!item)return <div className="stock-detail stock-empty"><p className="help">ยังไม่มีสินค้า / No items</p></div>;
 const pageCount=Math.max(1,Math.ceil(transactions.length/15)),current=Math.min(page,pageCount),paged=transactions.slice((current-1)*15,current*15);
 const lots=item.lots.filter(isVisibleLot);
 return <div className="stock-detail">
  <div className="stock-detail-head">
   {item.primaryPhotoId&&<Thumb id={item.primaryPhotoId} className="stock-detail-photo" alt={`รูปหลัก ${item.name}`}/>}
   <div>
    <p className="mono stock-eyebrow">{item.itemCode}</p><h3>{item.name}</h3>
    <p className="help">{item.categoryName} · {item.unit} · minimum {formatQuantity(item.minimumStock)} · expiry warn {item.expiryWarningDays} days</p>
    <div className="stock-mini">
     <MiniStat label="On hand" value={`${formatQuantity(item.totalOnHand)} ${item.unit}`}/>
     <MiniStat label="Usable" value={`${formatQuantity(item.usableOnHand)} ${item.unit}`} accent={item.isLowStock}/>
     <MiniStat label="Lot tracking" value={item.trackLot?"เปิด / On":"ปิด / Off"}/>
     <MiniStat label="Expiry" value={item.trackExpiry?"เปิด / On":"ปิด / Off"}/>
    </div>
   </div>
  </div>
  <div className="tabs stock-detail-tabs" role="tablist" aria-label="รายละเอียดสินค้า">
   {([["lots","Lots & balances"],["movements","Movement ledger"],["info","Item info"],["photos",`รูป (${item.photoCount})`]] as const).map(([k,label])=><button key={k} type="button" role="tab" className="tab" aria-selected={tab===k} onClick={()=>setTab(k)}>{label}</button>)}
  </div>
  {tab==="lots"&&<section>
   <h4>Lots / Location balances</h4>
   <div className="stock-lot-grid">{lots.map(lot=><div key={lot.id} className={"stock-lot is-"+lot.expiryState}>
    <div className="row stock-lot-top"><div><p className="mono">{lot.lotNumber}</p><p className="help">EXP {displayBe(lot.expiryDate,"-")}</p></div><ExpiryBadge state={lot.expiryState}/></div>
    <p className="stock-lot-qty num">{formatQuantity(lot.totalOnHand)} <span className="help">{item.unit}</span></p>
    <ul className="stock-lot-balances">{lot.balances.map(b=><li key={b.locationId}><span>{b.locationCode} · {b.locationName}</span><span className="num">{formatQuantity(b.onHand)}</span></li>)}</ul>
    {canWrite&&<div className="row stock-lot-actions">
     {lot.expiryState==="expired"&&lot.totalOnHand>0&&<button type="button" className="button danger small" onClick={()=>onDiscard(item,lot)}>ตัดทิ้ง (หมดอายุ) ทั้ง lot</button>}
     {lot.totalOnHand>0&&<button type="button" className="button secondary small" onClick={()=>go("issue",{lotId:lot.id,locationId:lot.balances[0]?.locationId??""})}>ตัด stock / Issue</button>}
     {lot.totalOnHand>0&&<button type="button" className="button secondary small" onClick={()=>go("move",{lotId:lot.id,locationId:lot.balances[0]?.locationId??""})}>ย้ายที่ / Move</button>}
     <button type="button" className="button secondary small" onClick={()=>onEditLot(item,lot)}>Edit Lot</button>
    </div>}
   </div>)}
   {!lots.length&&<p className="help stock-empty">ยังไม่มี Lot รับเข้า</p>}</div>
   {canWrite&&<button type="button" className="button secondary small" onClick={()=>go("receive",{itemId:item.id})}>รับเพิ่ม / Receive more</button>}
  </section>}
  {tab==="movements"&&<section>
   <h4>Movement ledger</h4>
   {paged.map(t=><TransactionRow key={t.id} transaction={t} onReverse={()=>onReverse(t)}/>)}
   {!transactions.length&&<p className="help stock-empty">ยังไม่มี transaction</p>}
   {pageCount>1&&<div className="row stock-pager"><button type="button" className="button secondary small" disabled={current<=1} onClick={()=>setPage(current-1)}>ก่อนหน้า</button><span className="num">{current} / {pageCount}</span><button type="button" className="button secondary small" disabled={current>=pageCount} onClick={()=>setPage(current+1)}>ถัดไป</button></div>}
  </section>}
  {tab==="info"&&<dl className="stock-info">
   {([["Category",item.categoryName],["Catalog no.",item.catalogNo??"-"],["Manufacturer",item.manufacturer??"-"],["Storage",item.storageCondition??"-"],["Tracking",`${item.trackLot?"Lot":"No lot"} · ${item.trackExpiry?"Expiry":"No expiry"}`],["Default issue qty",item.defaultIssueQty==null?"-":formatQuantity(item.defaultIssueQty)]] as const).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
  </dl>}
  {tab==="photos"&&<StockPhotoGallery key={item.id} target="item" targetId={item.id} canWrite={canWrite} onChanged={()=>void reload()}/>}
 </div>;
}

export function TransactionRow({transaction:t,onReverse}:{transaction:StockTransaction;onReverse:()=>void}){
 const first=t.lines[0];
 return <div className="stock-tx">
  <div className="row stock-tx-top">
   <div><div className="row"><MovementBadge type={t.transactionType}/><span className="mono">{first?.lotNumber??"-"}</span>{t.reversedByTransactionId&&<span className="badge neutral">REVERSED</span>}</div>
    <p className="help">{displayBeDateTime(t.createdAt)} · {t.createdByName??"-"}</p></div>
   <div className="stock-tx-lines">{t.lines.map((line,i)=><p key={i} className={"num "+(line.quantity>0?"stock-good":"stock-low")}>{line.quantity>0?"+":""}{formatQuantity(line.quantity)} {line.unit} · {line.locationCode}</p>)}
    {t.canReverse&&<button type="button" className="button secondary small" onClick={onReverse}>Reverse</button>}</div>
  </div>
  {(t.purpose||t.reference||t.note)&&<p className="help">{[t.purpose&&`Purpose: ${t.purpose}`,t.reference&&`Ref: ${t.reference}`,t.note].filter(Boolean).join(" · ")}</p>}
 </div>;
}

/** The item's main photo (thumbnail); an empty square when it has none. */
function Thumb({id,className,alt}:{id:string|null;className:string;alt:string}){
 if(!id)return <span className={className+" is-empty"} aria-hidden="true"/>;
 // eslint-disable-next-line @next/next/no-img-element -- next/image inline styles are blocked by the CSP
 return <img className={className} src={stockPhotoUrl(id,"thumb")} alt={alt} loading="lazy"/>;
}
function MiniStat({label,value,accent=false}:{label:string;value:string;accent?:boolean}){return <div className="stock-mini-stat"><span>{label}</span><strong className={accent?"stock-low":""}>{value}</strong></div>;}

function LotEditDialog({item,lot,onClose,onSaved}:{item:StockItem;lot:StockLot;onClose:()=>void;onSaved:()=>void}){
 const [lotNumber,setLotNumber]=useState(lot.lotNumber),[expiryDate,setExpiryDate]=useState(lot.expiryDate??""),[reason,setReason]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function save(e:React.FormEvent){
  e.preventDefault();
  if(busy||!lotNumber.trim()||(item.trackExpiry&&!expiryDate)||!reason.trim())return;
  if(!window.confirm(`ยืนยันแก้ไข Lot ${lot.lotNumber} ให้เป็น ${lotNumber.trim()} และปรับข้อมูลที่อ้างอิงทั้งระบบหรือไม่?`))return;
  setBusy(true);setError("");
  try{await stockApi(`/api/stock/lots/${lot.id}`,"PATCH",{lotNumber:lotNumber.trim(),expiryDate:item.trackExpiry?expiryDate||null:null,reason:reason.trim()});onSaved();}
  catch(err){setError(errorText(err,"แก้ไข Lot ไม่สำเร็จ"));}finally{setBusy(false);}
 }
 return <div className="stock-modal" role="dialog" aria-modal="true" aria-labelledby="stock-lot-edit" onClick={onClose}>
  <form className="stock-modal-card" onClick={e=>e.stopPropagation()} onSubmit={save}>
   <p className="stock-eyebrow">Global lot correction</p><h3 id="stock-lot-edit">แก้ไข Lot และวันหมดอายุ</h3>
   <p className="help">{item.itemCode} · ยอดคงเหลือ {formatQuantity(lot.totalOnHand)} {item.unit}</p>
   <p className="notice warning-notice">การบันทึกจะเปลี่ยนข้อมูลต้นทางของ Lot เดิม ทำให้ประวัติรับ-จ่าย ยอดคงเหลือ FEFO การสแกน และรายงานที่อ้างอิง Lot นี้แสดงค่าใหม่ โดยไม่ลบรายการเดิม</p>
   <div className="form-grid">
    <div className="field"><label htmlFor="stock-lot-number">ชื่อ Lot ใหม่</label><input id="stock-lot-number" required maxLength={120} value={lotNumber} onChange={e=>setLotNumber(e.target.value)}/></div>
    <div className="field"><label htmlFor="stock-lot-expiry">วันหมดอายุใหม่</label>{item.trackExpiry?<ThaiDateInput id="stock-lot-expiry" required value={expiryDate} onChange={setExpiryDate}/>:<input id="stock-lot-expiry" disabled value="-"/>}</div>
   </div>
   <div className="field"><label htmlFor="stock-lot-reason">เหตุผลการแก้ไข</label><input id="stock-lot-reason" required maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} placeholder="เช่น แก้ตามฉลากสินค้าจริง"/></div>
   {error&&<p className="notice" role="alert">{error}</p>}
   <div className="row stock-modal-actions"><button type="button" className="button secondary" onClick={onClose}>ยกเลิก</button><button type="submit" className="button" disabled={busy}>{busy?"กำลังบันทึก…":"บันทึกการแก้ไขทั้งระบบ"}</button></div>
  </form>
 </div>;
}

/** Port of Stock-BM components/discard-expired-dialog.tsx. */
function DiscardExpiredDialog({item,lot,onClose,onDone}:{item:StockItem;lot:StockLot;onClose:()=>void;onDone:(text:string)=>void}){
 const [note,setNote]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const balances=lot.balances.filter(b=>b.onHand>0),total=balances.reduce((s,b)=>s+b.onHand,0);
 async function submit(){
  setBusy(true);setError("");
  try{await stockApi(`/api/stock/lots/${lot.id}/discard`,"POST",{note:note.trim()||null});onDone(`ตัดทิ้ง ${item.itemCode} lot ${lot.lotNumber} แล้ว ${formatQuantity(lot.totalOnHand)} ${item.unit}`);}
  catch(e){setError(errorText(e,"ตัดทิ้งไม่สำเร็จ"));}finally{setBusy(false);}
 }
 return <div className="stock-modal" role="dialog" aria-modal="true" aria-labelledby="stock-discard" onClick={onClose}>
  <div className="stock-modal-card" onClick={e=>e.stopPropagation()}>
   <h3 id="stock-discard">ตัดทิ้ง lot หมดอายุ</h3>
   <p className="help">{item.itemCode} · {item.name} · Lot {lot.lotNumber} · EXP {displayBe(lot.expiryDate,"-")}</p>
   <p>ระบบจะตัดยอดคงเหลือทั้งหมดของ lot นี้ให้เป็น 0 และบันทึกเป็นการจ่ายออก (purpose: ทิ้ง — หมดอายุ) ตามที่อยู่ด้านล่าง</p>
   <ul className="stock-lot-balances">{balances.map(b=><li key={b.locationId}><span>{b.locationCode} · {b.locationName}</span><span className="num">{formatQuantity(b.onHand)} {item.unit}</span></li>)}</ul>
   <p><strong>รวมที่จะตัดทิ้ง</strong> <span className="num">{formatQuantity(total)} {item.unit}</span></p>
   <div className="field"><label htmlFor="stock-discard-note">หมายเหตุ (ไม่บังคับ)</label><input id="stock-discard-note" maxLength={1000} value={note} onChange={e=>setNote(e.target.value)} placeholder="เช่น ทิ้งเป็นขยะติดเชื้อ, ผู้ทำลาย, เลขที่ใบทำลาย"/></div>
   {error&&<p className="notice" role="alert">{error}</p>}
   <div className="row stock-modal-actions"><button type="button" className="button secondary" onClick={onClose}>ยกเลิก</button><button type="button" className="button danger" disabled={busy} onClick={()=>void submit()}>{busy?"กำลังตัดทิ้ง…":"ยืนยันตัดทิ้ง"}</button></div>
  </div>
 </div>;
}
