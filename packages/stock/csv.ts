// Port of Stock-BM lib/bm/csv.ts: balances, movements and vendor performance.
import {formatDate,formatDateTime,formatQuantity,type StockWorkspace} from './rules';
import {CRITERION_LABELS,ISSUE_STATUS_LABELS,ISSUE_TYPE_LABELS} from './vendor-vocab';
import type {Snapshot} from './evaluation';
import type {VendorIssue} from './receiving';

function escapeCsv(value:unknown){
 let text=String(value??'');
 // A cell starting with = + - @ would run as a formula in Excel; a leading apostrophe keeps it as text.
 if(/^[=+\-@\t\r]/.test(text)&&!/^-?\d/.test(text))text=`'${text}`;
 return /[",\r\n]/.test(text)?`"${text.replaceAll('"','""')}"`:text;
}
const csv=(rows:unknown[][])=>`﻿${rows.map(row=>row.map(escapeCsv).join(',')).join('\r\n')}\r\n`;

export function buildBalancesCsv(workspace:StockWorkspace){
 const rows:unknown[][]=[['Item code','Item name','Category','Lot','Expiry','Location','On hand','Unit','Status']];
 for(const item of workspace.items)for(const lot of item.lots)for(const balance of lot.balances){
  if(balance.onHand===0)continue;
  rows.push([item.itemCode,item.name,item.categoryName,lot.lotNumber,formatDate(lot.expiryDate),`${balance.locationCode} ${balance.locationName}`,formatQuantity(balance.onHand),item.unit,lot.expiryState]);
 }
 return csv(rows);
}
export function buildMovementsCsv(workspace:StockWorkspace){
 const rows:unknown[][]=[['Date','Type','Item code','Item name','Lot','Location','Quantity','Unit','Purpose','Reference','Note','User']];
 for(const t of workspace.transactions)for(const line of t.lines)
  rows.push([formatDateTime(t.createdAt),t.transactionType,line.itemCode,line.itemName,line.lotNumber,line.locationCode,formatQuantity(line.quantity),line.unit,t.purpose??'',t.reference??'',t.note??'',t.createdByName??'']);
 return csv(rows);
}
/** BM lib/bm/stock-vendor-filter: keep the items mapped to one vendor, their movements, and counts worked out again. */
export function filterByVendor(workspace:StockWorkspace,vendorId:string|null):StockWorkspace{
 if(!vendorId||vendorId==='all')return workspace;
 const items=workspace.items.filter(i=>i.vendorIds.includes(vendorId)),ids=new Set(items.map(i=>i.id));
 const transactions=workspace.transactions.map(t=>({...t,lines:t.lines.filter(l=>ids.has(l.itemId))})).filter(t=>t.lines.length>0);
 const activeItems=items.filter(i=>i.isActive),stockedLots=items.flatMap(i=>i.lots).filter(l=>l.totalOnHand>0);
 const activeLocationIds=new Set(stockedLots.flatMap(l=>l.balances.filter(b=>b.onHand>0).map(b=>b.locationId)));
 return {...workspace,items,transactions,activeItemCount:activeItems.length,lowStockItemCount:activeItems.filter(i=>i.isLowStock).length,
  expiringLotCount:stockedLots.filter(l=>l.expiryState==='expiring').length,expiredLotCount:stockedLots.filter(l=>l.expiryState==='expired').length,
  locationCount:workspace.locations.filter(l=>l.isActive&&activeLocationIds.has(l.id)).length};
}

/** BM buildVendorPerformanceCsv: the 8 criteria of one fiscal year, the coverage, and the vendor's issues. */
export function buildVendorPerformanceCsv(p:Snapshot,issues:VendorIssue[]){
 const rows:unknown[][]=[['ผู้ขาย','ปีงบประมาณ (พ.ศ.)','เกณฑ์','ตัวตั้ง','ตัวหาร','ผล (%)']];
 for(const c of p.criteria)rows.push([`${p.vendor.vendorCode} · ${p.vendor.name}`,p.fiscalYear,CRITERION_LABELS[c.criterionCode]??c.criterionCode,c.numerator,c.applicable?c.denominator:'N/A',c.percentage==null?'N/A':c.percentage]);
 rows.push([]);
 rows.push(['ช่วงข้อมูล',p.coverage.startDate,p.coverage.endDate,'ตรวจรับแล้ว',p.coverage.completed,'ค้างประเมิน',p.coverage.pending]);
 rows.push(['ตัวเลขนี้เป็นข้อมูลสด ไม่ใช่คะแนนอย่างเป็นทางการ']);
 rows.push([]);
 rows.push(['รหัสปัญหา','ประเภท','สถานะ','เปิดเมื่อ','รายละเอียด','หมายเหตุการแก้ไข']);
 for(const i of issues)rows.push([i.id,ISSUE_TYPE_LABELS[i.issueType]??i.issueType,ISSUE_STATUS_LABELS[i.status]??i.status,i.openedAt,i.description,i.resolutionNote??'']);
 return csv(rows);
}
