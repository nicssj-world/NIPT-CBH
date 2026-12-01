// ระบบ Stock น้ำยา (Owner 2026-12-01): a port of Stock-BM lib/bm/rules.ts and lib/bm/types.ts (HPV, equipment and
// manufacturer barcode fields left out; QR and barcode scanning come in a later round).

export type StockTransactionType='receive'|'issue'|'move'|'adjustment'|'reversal';
export type ExpiryState='ok'|'expiring'|'expired'|'none';

export interface StockCategory{id:string;name:string;isActive:boolean}
export interface StockLocation{id:string;code:string;name:string;storageCondition:string|null;isActive:boolean;photoCount:number}
export interface StockBalance{lotId:string;locationId:string;locationCode:string;locationName:string;onHand:number}
export interface StockLot{id:string;itemId:string;lotNumber:string;expiryDate:string|null;expiryState:ExpiryState;internalQrToken:string;createdAt:string;totalOnHand:number;usableOnHand:number;balances:StockBalance[]}
export interface StockVendorOption{id:string;code:string;name:string;isActive:boolean}
export interface StockItem{
 id:string;itemCode:string;name:string;categoryId:string;categoryName:string;unit:string;minimumStock:number;expiryWarningDays:number;defaultIssueQty:number|null;
 storageCondition:string|null;catalogNo:string|null;manufacturer:string|null;trackLot:boolean;trackExpiry:boolean;locationIds:string[];vendorIds:string[];isActive:boolean;
 totalOnHand:number;usableOnHand:number;isLowStock:boolean;lots:StockLot[];primaryPhotoId:string|null;photoCount:number;
 /** Manufacturer barcodes (GTIN / package code) of the item (round S3). */
 barcodes:{id:string;barcode:string}[];
}
export interface StockTransactionLine{lotId:string;lotNumber:string;itemId:string;itemCode:string;itemName:string;unit:string;locationId:string;locationCode:string;locationName:string;quantity:number}
export interface StockTransaction{
 id:string;transactionType:StockTransactionType;reference:string|null;purpose:string|null;note:string|null;overrideReason:string|null;
 sourceTransactionId:string|null;reversedByTransactionId:string|null;createdBy:string;createdByName:string|null;createdAt:string;canReverse:boolean;lines:StockTransactionLine[];
}
export interface StockWorkspace{
 categories:StockCategory[];locations:StockLocation[];vendorOptions:StockVendorOption[];items:StockItem[];transactions:StockTransaction[];
 activeItemCount:number;lowStockItemCount:number;expiringLotCount:number;expiredLotCount:number;locationCount:number;
}

const DAY_MS=24*60*60*1000;
export function bangkokDateKey(value:string|Date){
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(value));
 const map=new Map(parts.map(part=>[part.type,part.value]));
 return `${map.get('year')}-${map.get('month')}-${map.get('day')}`;
}
export const todayBangkok=()=>bangkokDateKey(new Date());
export function daysUntil(dateText:string,today=todayBangkok()){
 const date=new Date(`${dateText}T00:00:00+07:00`).getTime(),base=new Date(`${today}T00:00:00+07:00`).getTime();
 return Math.round((date-base)/DAY_MS);
}
export function getExpiryState(expiryDate:string|null,warningDays=90,today=todayBangkok()):ExpiryState{
 if(!expiryDate)return 'none';
 const remaining=daysUntil(expiryDate,today);
 if(remaining<0)return 'expired';
 if(remaining<=warningDays)return 'expiring';
 return 'ok';
}
export function sortLotsFefo<T extends Pick<StockLot,'expiryDate'|'createdAt'|'lotNumber'>>(lots:T[]){
 return [...lots].sort((a,b)=>{
  const aDate=a.expiryDate??'9999-12-31',bDate=b.expiryDate??'9999-12-31';
  if(aDate!==bDate)return aDate.localeCompare(bDate);
  if(a.createdAt!==b.createdAt)return a.createdAt.localeCompare(b.createdAt);
  return a.lotNumber.localeCompare(b.lotNumber);
 });
}
export function suggestedUsableLot(lots:StockLot[]){return sortLotsFefo(lots).find(lot=>lot.usableOnHand>0&&lot.expiryState!=='expired')??null;}
/** BM lib/server/stock.ts: an active item is low when its usable (not expired) balance is at or below the minimum. */
export const isLowStock=(item:{isActive:boolean;usableOnHand:number;minimumStock:number})=>item.isActive&&item.usableOnHand<=item.minimumStock;
export const formatQuantity=(value:number)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:3}).format(value);
export function formatDate(value:string|null){
 if(!value)return '-';
 const date=/^\d{4}-\d{2}-\d{2}$/.test(value)?new Date(`${value}T00:00:00+07:00`):new Date(value);
 if(Number.isNaN(date.getTime()))return '-';
 return new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeZone:'Asia/Bangkok'}).format(date);
}
export const formatDateTime=(value:string)=>new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'}).format(new Date(value));

/** BM discardExpiredLot: the purpose and override reason written on the issue that writes off an expired lot. */
export const EXPIRED_DISCARD_PURPOSE='ทิ้ง — หมดอายุ';
export const EXPIRED_DISCARD_OVERRIDE='ตัดทิ้ง lot หมดอายุ';
