"use client";
import type {StockItem,StockLot,StockTransaction} from "../../../packages/stock/rules";

// Status words of Stock-BM (ItemStatus, ExpiryBadge, MovementBadge, StockMetric); status is always shown in words.
export function ItemStatus({item}:{item:StockItem}){
 if(item.lots.some(l=>l.totalOnHand>0&&l.expiryState==="expired"))return <span className="badge danger">EXPIRED</span>;
 if(item.isLowStock)return <span className="badge danger">LOW</span>;
 if(item.lots.some(l=>l.totalOnHand>0&&l.expiryState==="expiring"))return <span className="badge warning">EXPIRING</span>;
 return <span className="badge success">OK</span>;
}
export function ExpiryBadge({state}:{state:StockLot["expiryState"]}){
 const text=state==="expired"?"Expired":state==="expiring"?"Expiring":state==="none"?"No expiry":"OK";
 return <span className={"badge "+(state==="expired"?"danger":state==="expiring"?"warning":"success")}>{text}</span>;
}
const MOVEMENT_TONE:Record<StockTransaction["transactionType"],string>={receive:"success",issue:"danger",move:"info",adjustment:"warning",reversal:"neutral"};
export function MovementBadge({type}:{type:StockTransaction["transactionType"]}){return <span className={"badge stock-movement "+MOVEMENT_TONE[type]}>{type}</span>;}
export function Metric({label,value,detail,tone,active,onClick}:{label:string;value:number|string;detail:string;tone:"neutral"|"ok"|"warning"|"danger";active?:boolean;onClick?:()=>void}){
 return <button type="button" className={`stock-metric tone-${tone}${active?" is-active":""}`} aria-pressed={active} onClick={onClick} disabled={!onClick}>
  <span className="stock-metric-label">{label}</span><strong className="num">{value}</strong><span className="help">{detail}</span>
 </button>;
}
