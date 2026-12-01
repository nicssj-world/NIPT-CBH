import Link from "next/link";
import {redirect} from "next/navigation";
import {currentUser} from "../../../../server/http";
import {authorize} from "../../../../../packages/security/policy";
import {withTransaction} from "../../../../../packages/db/connection";
import {stockWorkspace} from "../../../../../packages/stock/service";
import {filterByVendor} from "../../../../../packages/stock/csv";
import {formatQuantity,type StockItem} from "../../../../../packages/stock/rules";
import {displayBe,displayBeDateTime} from "../../../../../packages/domain/thai-date";
import {PrintButton} from "../../../../components/stock/print-button";
import "../../../../components/stock/stock.css";

// Port of Stock-BM app/(protected)/reports/stock-summary (equipment filter replaced by the vendor filter NIPT has; the styles
// live in stock.css because the CSP blocks inline <style>).
type RiskTone="danger"|"warning"|"low";
const atRiskLots=(item:StockItem)=>item.lots.filter(l=>l.totalOnHand>0&&(l.expiryState==="expired"||l.expiryState==="expiring")).sort((a,b)=>(a.expiryDate??"9999-12-31").localeCompare(b.expiryDate??"9999-12-31"));
function riskTags(item:StockItem){
 const lots=atRiskLots(item),tags:{label:string;tone:RiskTone}[]=[];
 if(lots.some(l=>l.expiryState==="expired"))tags.push({label:"หมดอายุ",tone:"danger"});
 if(lots.some(l=>l.expiryState==="expiring"))tags.push({label:"ใกล้หมดอายุ",tone:"warning"});
 if(item.isLowStock)tags.push({label:"ต่ำกว่าขั้นต่ำ",tone:"low"});
 return tags;
}
export default async function StockSummaryPage({searchParams}:{searchParams:Promise<{vendorId?:string|string[]}>}){
 const user=(await currentUser())!;if(!authorize(user,"stock.read",{},"read"))redirect("/");
 const workspace=await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return stockWorkspace(db,user);});
 const requested=(await searchParams).vendorId,vendorId=typeof requested==="string"?requested:"all";
 const vendor=workspace.vendorOptions.find(v=>v.id===vendorId);
 const stock=filterByVendor(workspace,vendor?vendorId:"all");
 const score=(i:StockItem)=>atRiskLots(i).some(l=>l.expiryState==="expired")?0:atRiskLots(i).length?1:2;
 const riskItems=stock.items.filter(i=>i.isActive&&(i.isLowStock||atRiskLots(i).length>0)).sort((a,b)=>score(a)-score(b)||a.itemCode.localeCompare(b.itemCode));
 const recent=stock.transactions.slice(0,15);
 const name=(await withTransaction(db=>db.query<{display_name:string;username:string}>("SELECT display_name,username FROM app_user WHERE id=$1",[user.id]))).rows[0];
 return <main className="stock-report-page">
  <div className="stock-report-toolbar print-hidden">
   <Link href="/stock" className="button secondary">กลับ น้ำยาและวัสดุ</Link>
   <form action="/stock/summary" className="stock-report-filter">
    <label htmlFor="stock-report-vendor">Vendor</label>
    <select id="stock-report-vendor" name="vendorId" defaultValue={vendor?.id??"all"}><option value="all">ทุก Vendor</option>{workspace.vendorOptions.map(v=><option key={v.id} value={v.id}>{v.code} · {v.name}</option>)}</select>
    <button type="submit" className="button secondary">กรอง</button>
   </form>
   <PrintButton/>
  </div>
  <section className="stock-report-sheet">
   <header className="stock-report-heading">
    <div><p className="stock-report-kicker">NIPT · Stock Control</p><h1>รายงานสรุปสถานะคลังและความเสี่ยง</h1><p>NIPT Stock Compliance Brief</p></div>
    <dl className="stock-report-meta">
     <div><dt>จัดทำเมื่อ</dt><dd>{displayBeDateTime(new Date())}</dd></div>
     <div><dt>ผู้จัดทำ</dt><dd>{name?`${name.display_name} (${name.username})`:"-"}</dd></div>
     <div><dt>Vendor</dt><dd>{vendor?`${vendor.code} · ${vendor.name}`:"ทุก Vendor"}</dd></div>
    </dl>
   </header>
   <dl className="stock-report-summary" aria-label="Stock summary">
    <SummaryMetric label="รายการที่ใช้งาน" value={stock.activeItemCount} detail="Active items"/>
    <SummaryMetric label="ต่ำกว่าขั้นต่ำ" value={stock.lowStockItemCount} detail="Low stock" tone="danger"/>
    <SummaryMetric label="ใกล้หมดอายุ" value={stock.expiringLotCount} detail="Expiring lots" tone="warning"/>
    <SummaryMetric label="หมดอายุ" value={stock.expiredLotCount} detail="Expired lots" tone="danger"/>
    <SummaryMetric label="จุดจัดเก็บ" value={stock.locationCount} detail="Active locations"/>
   </dl>
   <section className="stock-report-section">
    <div className="stock-report-section-heading"><div><p>Action queue</p><h2>รายการที่ต้องติดตาม</h2></div><span>{riskItems.length} รายการ</span></div>
    <table className="stock-report-table stock-report-risk-table">
     <thead><tr><th>รายการ</th><th>ยอดใช้ได้</th><th>ขั้นต่ำ</th><th>Lot / วันหมดอายุ</th><th>สถานะที่ต้องดำเนินการ</th></tr></thead>
     <tbody>
      {riskItems.map(item=>{const lots=atRiskLots(item);return <tr key={item.id}>
       <td><b>{item.itemCode}</b><span>{item.name}</span><small>{item.categoryName} · {item.unit}</small></td>
       <td className={item.isLowStock?"quantity danger":"quantity"}>{formatQuantity(item.usableOnHand)} {item.unit}</td>
       <td className="quantity">{formatQuantity(item.minimumStock)} {item.unit}</td>
       <td>{lots.length?lots.map(l=><div key={l.id} className="lot-line"><b>{l.lotNumber}</b><span>EXP {displayBe(l.expiryDate,"-")} · {formatQuantity(l.totalOnHand)} {item.unit}</span></div>):<span className="stock-report-muted">ไม่มี lot ใกล้หมดอายุ</span>}</td>
       <td><div className="risk-tags">{riskTags(item).map(t=><span key={t.label} className={"risk-tag "+t.tone}>{t.label}</span>)}</div></td>
      </tr>;})}
      {!riskItems.length&&<tr><td colSpan={5} className="stock-report-empty">ไม่พบรายการที่ต้องติดตาม ณ เวลาที่สร้างรายงาน</td></tr>}
     </tbody>
    </table>
   </section>
   <section className="stock-report-section stock-report-transactions">
    <div className="stock-report-section-heading"><div><p>Traceability</p><h2>รายการเคลื่อนไหวล่าสุด</h2></div><span>{recent.length} รายการล่าสุด</span></div>
    <table className="stock-report-table">
     <thead><tr><th>วันเวลา</th><th>ประเภท</th><th>รายการ / Lot</th><th>ปริมาณ</th><th>อ้างอิง / วัตถุประสงค์</th><th>ผู้ดำเนินการ</th></tr></thead>
     <tbody>
      {recent.map(t=><tr key={t.id}><td>{displayBeDateTime(t.createdAt)}</td><td><span className="transaction-type">{t.transactionType}</span></td>
       <td>{t.lines.map(l=><div key={`${l.lotId}-${l.locationId}`} className="transaction-line"><b>{l.itemCode}</b> · {l.lotNumber}<span>{l.locationCode}</span></div>)}</td>
       <td className="quantity">{t.lines.map(l=><div key={`${l.lotId}-${l.locationId}`}>{l.quantity>0?"+":""}{formatQuantity(l.quantity)} {l.unit}</div>)}</td>
       <td>{[t.reference,t.purpose,t.note].filter(Boolean).join(" · ")||"-"}</td><td>{t.createdByName??"-"}</td></tr>)}
      {!recent.length&&<tr><td colSpan={6} className="stock-report-empty">ยังไม่มีรายการเคลื่อนไหว</td></tr>}
     </tbody>
    </table>
   </section>
   <footer className="stock-report-footer">เอกสารนี้สร้างจากข้อมูลคลัง ณ เวลาที่ระบุ · ใช้สำหรับทบทวนสถานะและติดตามความเสี่ยงของ stock</footer>
  </section>
 </main>;
}
function SummaryMetric({label,value,detail,tone}:{label:string;value:number;detail:string;tone?:"danger"|"warning"}){return <div className={tone??""}><dt>{label}</dt><dd>{value}</dd><small>{detail}</small></div>;}
