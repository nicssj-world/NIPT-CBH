import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {LabError,assertSession,audit,need,uuid,type Staff} from '../lab/core';
import {parseBarcode} from './barcode';
import {issueStock,stockWorkspace} from './service';
import type {ExpiryState,StockBalance} from './rules';

// สแกนบาร์โค้ดผู้ผลิต (Owner 2026-12-01, round S3; no stock QR stickers). Port of Stock-BM resolveScan / quickIssueByCode /
// issueBatch, with the manufacturer barcode resolved the way BM's receiving package scan does: GTIN (or HIBC primary / the raw
// code) -> item barcodes; the GS1 lot (AI 10) -> that item's lot; otherwise a lot barcode stored at receipt.

type Row=Record<string,unknown>;
const s=(v:unknown)=>typeof v==='string'?v:v==null?'':String(v);
export type ScanLot={id:string;lotNumber:string;expiryDate:string|null;expiryState:ExpiryState;totalOnHand:number;balances:StockBalance[];suggestedLocationId:string|null};
export type ScanCandidate={itemId:string;itemCode:string;itemName:string;lotId?:string;lotNumber?:string};
export type ScanResult={kind:'lot'|'item'|'ambiguous'|'unknown';code:string;
 parsed:{standard:string|null;gtin:string|null;lot:string|null;expiry:string|null;serial:string|null};
 itemId?:string;itemCode?:string;itemName?:string;unit?:string;defaultIssueQty?:number|null;lot?:ScanLot;lots?:ScanLot[];candidates?:ScanCandidate[]};

export const scanInput=z.strictObject({code:z.string().trim().min(1).max(4000),symbologyId:z.string().trim().max(20).nullish().transform(v=>v??null)});
const toScanLot=(l:{id:string;lotNumber:string;expiryDate:string|null;expiryState:ExpiryState;totalOnHand:number;balances:StockBalance[]}):ScanLot=>({id:l.id,lotNumber:l.lotNumber,expiryDate:l.expiryDate,
 expiryState:l.expiryState,totalOnHand:l.totalOnHand,balances:l.balances.filter(b=>b.onHand>0),suggestedLocationId:[...l.balances].filter(b=>b.onHand>0).sort((a,b)=>b.onHand-a.onHand)[0]?.locationId??null});

export async function resolveScan(db:Queryable,user:Staff,input:unknown):Promise<ScanResult>{
 await assertSession(db,user);need(user,'stock.read','read');
 const v=scanInput.parse(input),p=parseBarcode(v.code,v.symbologyId);
 const parsed={standard:p.standard,gtin:p.gtin,lot:p.lot,expiry:p.expiry,serial:p.serial};
 const keys=[...new Set([p.gtin,p.hibcPrimary,v.code].filter((x):x is string=>!!x))];
 const itemIds=(await db.query<{item_id:string}>('SELECT DISTINCT item_id FROM stock_item_barcode WHERE barcode=ANY($1::text[])',[keys])).rows.map(r=>r.item_id);
 const lotIds=new Set((await db.query<{lot_id:string}>('SELECT DISTINCT lot_id FROM stock_lot_barcode WHERE barcode=$1',[v.code])).rows.map(r=>r.lot_id));
 if(itemIds.length&&p.lot)for(const r of (await db.query<{id:string}>('SELECT id FROM stock_lot WHERE item_id=ANY($1::uuid[]) AND lower(lot_number)=lower($2)',[itemIds,p.lot])).rows)lotIds.add(r.id);
 if(itemIds.length&&p.lot)for(const r of (await db.query<{lot_id:string}>('SELECT b.lot_id FROM stock_lot_barcode b JOIN stock_lot l ON l.id=b.lot_id WHERE l.item_id=ANY($1::uuid[]) AND b.barcode=$2',[itemIds,p.lot])).rows)lotIds.add(r.lot_id);
 if(!itemIds.length&&!lotIds.size)return {kind:'unknown',code:v.code,parsed};
 const ws=await stockWorkspace(db,user,{includeTransactions:false});
 const lots=ws.items.flatMap(i=>i.lots.filter(l=>lotIds.has(l.id)).map(l=>({item:i,lot:l})));
 const lotItemIds=new Set(lots.map(x=>x.item.id));
 const items=ws.items.filter(i=>itemIds.includes(i.id)&&!lotItemIds.has(i.id));
 const candidates:ScanCandidate[]=[...lots.map(x=>({itemId:x.item.id,itemCode:x.item.itemCode,itemName:x.item.name,lotId:x.lot.id,lotNumber:x.lot.lotNumber})),...items.map(i=>({itemId:i.id,itemCode:i.itemCode,itemName:i.name}))];
 if(candidates.length>1)return {kind:'ambiguous',code:v.code,parsed,candidates};
 if(lots.length===1){const {item,lot}=lots[0];return {kind:'lot',code:v.code,parsed,itemId:item.id,itemCode:item.itemCode,itemName:item.name,unit:item.unit,defaultIssueQty:item.defaultIssueQty,lot:toScanLot(lot)};}
 const item=items[0];
 return {kind:'item',code:v.code,parsed,itemId:item.id,itemCode:item.itemCode,itemName:item.name,unit:item.unit,defaultIssueQty:item.defaultIssueQty,lots:item.lots.filter(l=>l.totalOnHand>0).map(toScanLot)};
}

/** BM quickIssueByCode: issue the item's default quantity (or 1) from the location holding most of the lot; an expired lot goes through the manual issue. */
export async function quickIssue(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'stock.write');
 const v=z.strictObject({lotId:uuid}).parse(input);
 const ws=await stockWorkspace(db,user,{includeTransactions:false});
 const item=ws.items.find(i=>i.lots.some(l=>l.id===v.lotId)),lot=item?.lots.find(l=>l.id===v.lotId);
 if(!item||!lot)throw new LabError('STOCK_LOT_NOT_FOUND',404);
 const ctx=toScanLot(lot),balance=ctx.balances.find(b=>b.locationId===ctx.suggestedLocationId)??ctx.balances[0];
 if(!balance)throw new LabError('STOCK_LOT_EMPTY',409,{lotNumber:lot.lotNumber});
 if(lot.expiryState==='expired')throw new LabError('STOCK_QUICK_ISSUE_EXPIRED',409,{lotNumber:lot.lotNumber});
 const quantity=item.defaultIssueQty??1;
 if(quantity>balance.onHand)throw new LabError('STOCK_INSUFFICIENT',409);
 const r=await issueStock(db,user,{lotId:lot.id,locationId:balance.locationId,quantity,purpose:'Barcode scan issue',reference:'auto-scan',note:null,overrideReason:null,expiredConfirmed:false});
 return {transactionId:r.transactionId,itemCode:item.itemCode,itemName:item.name,lotNumber:lot.lotNumber,locationCode:balance.locationCode,quantity,unit:item.unit};
}

/** BM issueBatch: one ledger transaction per line; a failed line does not undo the others (each runs in its own savepoint). */
export const batchInput=z.strictObject({purpose:z.string().trim().max(200).nullish().transform(v=>v||null),reference:z.string().trim().max(200).nullish().transform(v=>v||null),
 note:z.string().trim().max(1000).nullish().transform(v=>v||null),
 lines:z.array(z.strictObject({lotId:uuid,locationId:uuid,quantity:z.number().finite().positive().max(1e9),expiredConfirmed:z.boolean().default(false),overrideReason:z.string().trim().max(500).nullish().transform(v=>v||null)})).min(1).max(100)});
export async function issueBatch(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'stock.write');
 const v=batchInput.parse(input);
 const results:{lotId:string;ok:boolean;transactionId?:string;error?:string}[]=[];
 for(const [i,line] of v.lines.entries()){
  await db.query(`SAVEPOINT stock_batch_${i}`);
  try{const r=await issueStock(db,user,{...line,purpose:v.purpose,reference:v.reference,note:v.note});await db.query(`RELEASE SAVEPOINT stock_batch_${i}`);results.push({lotId:line.lotId,ok:true,transactionId:r.transactionId});}
  catch(e){await db.query(`ROLLBACK TO SAVEPOINT stock_batch_${i}`);const msg=e instanceof LabError?e.code:e instanceof Error?(/^(STOCK_[A-Z_]+)/.exec(e.message)?.[1]??'FAILED'):'FAILED';results.push({lotId:line.lotId,ok:false,error:msg});}
 }
 return {results};
}

// ── Item barcodes (BM item "Manufacturer barcode"; also learned from receiving) ───────────────────────────────────────
export const linkInput=z.strictObject({itemId:uuid,barcode:z.string().trim().min(1).max(200),symbology:z.string().trim().max(20).nullish().transform(v=>v||null)});
export async function linkItemBarcode(db:Queryable,user:Staff,input:unknown){
 await assertSession(db,user);need(user,'stock.write');
 const v=linkInput.parse(input),p=parseBarcode(v.barcode,v.symbology);
 // A GS1 package code is stored by its GTIN so every lot and expiry of the same product matches; anything else as scanned.
 const barcode=p.gtin??p.hibcPrimary??v.barcode;
 if(!(await db.query('SELECT 1 FROM stock_item WHERE id=$1',[v.itemId])).rows.length)throw new LabError('STOCK_ITEM_NOT_FOUND',404);
 const other=(await db.query<{item_code:string}>('SELECT i.item_code FROM stock_item_barcode b JOIN stock_item i ON i.id=b.item_id WHERE b.barcode=$1 AND b.item_id<>$2',[barcode,v.itemId])).rows[0];
 if(other)throw new LabError('STOCK_BARCODE_TAKEN',409,{itemCode:other.item_code});
 const r=(await db.query<{id:string}>(`INSERT INTO stock_item_barcode(item_id,barcode,symbology,standard,created_by) VALUES($1,$2,$3,$4,$5)
  ON CONFLICT(item_id,barcode) DO UPDATE SET barcode=excluded.barcode RETURNING id`,[v.itemId,barcode,v.symbology,p.standard??'manual',user.id])).rows[0];
 await db.query("INSERT INTO stock_audit_log(actor_id,action,entity_type,entity_id,detail) VALUES($1,'item.barcode.link','stock-item',$2,$3)",[user.id,v.itemId,JSON.stringify({barcode,standard:p.standard??'manual'})]);
 await audit(db,user,'STOCK_ITEM_BARCODE_LINK','stock_item',v.itemId);
 return {barcodeId:r.id,barcode};
}
export async function unlinkItemBarcode(db:Queryable,user:Staff,id:string){
 await assertSession(db,user);need(user,'stock.write');
 const r=(await db.query<Row>('DELETE FROM stock_item_barcode WHERE id=$1 RETURNING item_id,barcode',[uuid.parse(id)])).rows[0];
 if(!r)throw new LabError('NOT_FOUND',404);
 await db.query("INSERT INTO stock_audit_log(actor_id,action,entity_type,entity_id,detail) VALUES($1,'item.barcode.unlink','stock-item',$2,$3)",[user.id,s(r.item_id),JSON.stringify({barcode:s(r.barcode)})]);
 await audit(db,user,'STOCK_ITEM_BARCODE_UNLINK','stock_item',s(r.item_id));
 return {barcodeId:id};
}
