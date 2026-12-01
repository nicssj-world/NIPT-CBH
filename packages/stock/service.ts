import type {Queryable} from '../db/connection';
import {authorize} from '../security/policy';
import {LabError,assertSession,audit,need,uuid,type Staff} from '../lab/core';
import {getExpiryState,isLowStock,sortLotsFefo,EXPIRED_DISCARD_PURPOSE,EXPIRED_DISCARD_OVERRIDE,
 type StockBalance,type StockCategory,type StockItem,type StockLocation,type StockLot,type StockTransaction,type StockTransactionLine,type StockVendorOption,type StockWorkspace} from './rules';
import * as m from './model';

// ระบบ Stock น้ำยา (Owner 2026-12-01): a port of Stock-BM lib/server/stock.ts. The balance-changing steps run in the
// stock_* database functions (migration 236) exactly as BM's RPCs; this file builds the workspace, edits master data and
// writes the audit trail. Owner 2026-12-01: LAB_STAFF may do everything (BM's Admin-only steps included).

type Row=Record<string,unknown>;
const s=(v:unknown)=>typeof v==='string'?v:v instanceof Date?v.toISOString():v==null?'':String(v);
const ns=(v:unknown)=>v==null?null:s(v);
const n=(v:unknown)=>Number(v??0);
const dateKey=(v:unknown)=>v==null?null:v instanceof Date?v.toISOString().slice(0,10):s(v).slice(0,10);

async function writer(db:Queryable,user:Staff){await assertSession(db,user);need(user,'stock.write');}
/** BM writeAudit: the stock audit log keeps what was done (before/after, reasons); the shared audit chain records the action by name. */
async function log(db:Queryable,user:Staff,action:string,entityType:string,entityId:string|null,detail:Record<string,unknown>={}){
 await db.query('INSERT INTO stock_audit_log(actor_id,action,entity_type,entity_id,detail) VALUES($1,$2,$3,$4,$5)',[user.id,action,entityType,entityId,JSON.stringify(detail)]);
 await audit(db,user,'STOCK_'+action.replace(/^stock./,'').replace(/([a-z])([A-Z])/g,'$1_$2').replaceAll('.','_').toUpperCase(),entityType.replaceAll('-','_'),entityId??undefined);
}
async function reader(db:Queryable,user:Staff){await assertSession(db,user);need(user,'stock.read','read');}

/** BM getStockWorkspace: categories, locations, items with their lots (FEFO), balances per location, and the latest 500 movements. */
export async function stockWorkspace(db:Queryable,user:Staff,options:{includeTransactions?:boolean}={}):Promise<StockWorkspace>{
 await reader(db,user);
 const includeTransactions=options.includeTransactions??true;
 const canWrite=authorize(user,'stock.write',{},'write');
 const q=async(sql:string,params:unknown[]=[])=>(await db.query<Row>(sql,params)).rows;
 const categoryRows=await q('SELECT id,name,is_active FROM stock_category ORDER BY name');
 const locationRows=await q(`SELECT l.id,l.code,l.name,l.storage_condition,l.is_active,(SELECT count(*)::int FROM stock_photo p WHERE p.location_id=l.id AND p.removed_at IS NULL) photo_count FROM stock_location l ORDER BY l.code`);
 const itemRows=await q(`SELECT i.*,(SELECT p.id FROM stock_photo p WHERE p.item_id=i.id AND p.is_primary) primary_photo_id,
  (SELECT count(*)::int FROM stock_photo p WHERE p.item_id=i.id AND p.removed_at IS NULL) photo_count FROM stock_item i ORDER BY i.item_code`);
 const lotRows=await q('SELECT id,item_id,lot_number,expiry_date::text expiry_date,internal_qr_token,created_at FROM stock_lot ORDER BY created_at');
 const balanceRows=await q('SELECT lot_id,location_id,on_hand FROM stock_lot_location_balance');
 const vendorRows=await q('SELECT id,code,name,is_active FROM stock_vendor ORDER BY code');
 const itemLocationRows=await q('SELECT item_id,location_id FROM stock_item_location');
 const itemVendorRows=await q('SELECT item_id,vendor_id FROM stock_item_vendor');
 const barcodeRows=await q('SELECT id,item_id,barcode FROM stock_item_barcode ORDER BY created_at,id');
 const transactionRows=includeTransactions?await q(`SELECT t.*,u.display_name created_by_name FROM stock_transaction t JOIN app_user u ON u.id=t.created_by ORDER BY t.created_at DESC,t.id LIMIT 500`):[];
 const transactionLineRows=transactionRows.length?await q('SELECT transaction_id,lot_id,location_id,quantity FROM stock_movement_line WHERE transaction_id=ANY($1::uuid[]) ORDER BY created_at DESC,id',[transactionRows.map(r=>s(r.id))]):[];
 // A reversal outside the latest 500 still marks its source as reversed.
 const reversedRows=includeTransactions&&transactionRows.length?await q('SELECT id,source_transaction_id FROM stock_transaction WHERE source_transaction_id=ANY($1::uuid[])',[transactionRows.map(r=>s(r.id))]):[];

 const vendorOptions:StockVendorOption[]=vendorRows.map(r=>({id:s(r.id),code:s(r.code),name:s(r.name),isActive:Boolean(r.is_active)}));
 const group=(rows:Row[],k:string,v:string)=>{const map=new Map<string,string[]>();for(const r of rows)map.set(s(r[k]),[...(map.get(s(r[k]))??[]),s(r[v])]);return map;};
 const locationIdsByItem=group(itemLocationRows,'item_id','location_id'),vendorIdsByItem=group(itemVendorRows,'item_id','vendor_id');
 const categories:StockCategory[]=categoryRows.map(r=>({id:s(r.id),name:s(r.name),isActive:Boolean(r.is_active)}));
 const categoryMap=new Map(categories.map(c=>[c.id,c.name]));
 const locations:StockLocation[]=locationRows.map(r=>({id:s(r.id),code:s(r.code),name:s(r.name),storageCondition:ns(r.storage_condition),isActive:Boolean(r.is_active),photoCount:n(r.photo_count)}));
 const locationMap=new Map(locations.map(l=>[l.id,l]));
 const balancesByLot=new Map<string,StockBalance[]>();
 for(const b of balanceRows){
  const onHand=n(b.on_hand),location=locationMap.get(s(b.location_id));
  if(onHand===0||!location)continue;
  const lotId=s(b.lot_id);
  balancesByLot.set(lotId,[...(balancesByLot.get(lotId)??[]),{lotId,locationId:location.id,locationCode:location.code,locationName:location.name,onHand}]);
 }
 const itemRaw=new Map(itemRows.map(r=>[s(r.id),r]));
 const lotsByItem=new Map<string,StockLot[]>(),lotMap=new Map<string,StockLot>();
 for(const r of lotRows){
  const itemId=s(r.item_id),warningDays=Number(itemRaw.get(itemId)?.expiry_warning_days??90);
  const balances=(balancesByLot.get(s(r.id))??[]).sort((a,b)=>a.locationCode.localeCompare(b.locationCode));
  const totalOnHand=balances.reduce((sum,b)=>sum+b.onHand,0),expiryDate=dateKey(r.expiry_date),expiryState=getExpiryState(expiryDate,warningDays);
  const lot:StockLot={id:s(r.id),itemId,lotNumber:s(r.lot_number),expiryDate,expiryState,internalQrToken:s(r.internal_qr_token),createdAt:s(r.created_at),
   totalOnHand,usableOnHand:expiryState==='expired'?0:totalOnHand,balances};
  lotMap.set(lot.id,lot);lotsByItem.set(itemId,[...(lotsByItem.get(itemId)??[]),lot]);
 }
 const items:StockItem[]=itemRows.map(r=>{
  const lots=sortLotsFefo(lotsByItem.get(s(r.id))??[]),totalOnHand=lots.reduce((sum,l)=>sum+l.totalOnHand,0),usableOnHand=lots.reduce((sum,l)=>sum+l.usableOnHand,0);
  const minimumStock=n(r.minimum_stock),isActive=Boolean(r.is_active);
  return {id:s(r.id),itemCode:s(r.item_code),name:s(r.name),categoryId:s(r.category_id),categoryName:categoryMap.get(s(r.category_id))??'-',unit:s(r.unit),
   minimumStock,expiryWarningDays:Number(r.expiry_warning_days??90),defaultIssueQty:r.default_issue_qty==null?null:n(r.default_issue_qty),
   storageCondition:ns(r.storage_condition),catalogNo:ns(r.catalog_no),manufacturer:ns(r.manufacturer),trackLot:Boolean(r.track_lot),trackExpiry:Boolean(r.track_expiry),
   locationIds:locationIdsByItem.get(s(r.id))??[],vendorIds:vendorIdsByItem.get(s(r.id))??[],isActive,totalOnHand,usableOnHand,
   isLowStock:isLowStock({isActive,usableOnHand,minimumStock}),lots,primaryPhotoId:ns(r.primary_photo_id),photoCount:n(r.photo_count),
   barcodes:barcodeRows.filter(b=>b.item_id===r.id).map(b=>({id:s(b.id),barcode:s(b.barcode)}))};
 });
 const itemMap=new Map(items.map(i=>[i.id,i]));
 const reversedBy=new Map(reversedRows.map(r=>[s(r.source_transaction_id),s(r.id)]));
 const linesByTransaction=new Map<string,StockTransactionLine[]>();
 for(const r of transactionLineRows){
  const lot=lotMap.get(s(r.lot_id)),item=itemMap.get(lot?.itemId??''),location=locationMap.get(s(r.location_id));
  if(!lot||!item||!location)continue;
  const id=s(r.transaction_id);
  linesByTransaction.set(id,[...(linesByTransaction.get(id)??[]),{lotId:lot.id,lotNumber:lot.lotNumber,itemId:item.id,itemCode:item.itemCode,itemName:item.name,unit:item.unit,
   locationId:location.id,locationCode:location.code,locationName:location.name,quantity:n(r.quantity)}]);
 }
 const transactions:StockTransaction[]=transactionRows.map(r=>{
  const id=s(r.id),reversedByTransactionId=reversedBy.get(id)??null,source=ns(r.source_transaction_id);
  return {id,transactionType:s(r.transaction_type) as StockTransaction['transactionType'],reference:ns(r.reference_text),purpose:ns(r.purpose_text),note:ns(r.note),
   overrideReason:ns(r.override_reason),sourceTransactionId:source,reversedByTransactionId,createdBy:s(r.created_by),createdByName:ns(r.created_by_name),createdAt:s(r.created_at),
   canReverse:canWrite&&!reversedByTransactionId&&!source,lines:linesByTransaction.get(id)??[]};
 });
 const activeItems=items.filter(i=>i.isActive),stockedLots=items.flatMap(i=>i.lots).filter(l=>l.totalOnHand>0);
 return {categories,locations,vendorOptions,items,transactions,activeItemCount:activeItems.length,lowStockItemCount:activeItems.filter(i=>i.isLowStock).length,
  expiringLotCount:stockedLots.filter(l=>l.expiryState==='expiring').length,expiredLotCount:stockedLots.filter(l=>l.expiryState==='expired').length,
  locationCount:locations.filter(l=>l.isActive).length};
}

/** Postgres refusals of master-data writes as the module's codes (BM showed the same cases as 409 messages). */
async function guarded<T>(fn:()=>Promise<T>,codes:{unique?:string;foreign?:string}):Promise<T>{
 try{return await fn();}catch(e){const c=(e as {code?:string}).code;
  if(c==='23505'&&codes.unique)throw new LabError(codes.unique,409);
  if(c==='23503'&&codes.foreign)throw new LabError(codes.foreign,409);
  throw e;}
}
/** Runs the statement in a savepoint so a refused write (unique / foreign key) leaves the caller's transaction usable. */
async function savepoint<T>(db:Queryable,fn:()=>Promise<T>):Promise<T>{
 await db.query('SAVEPOINT stock_write');
 try{const r=await fn();await db.query('RELEASE SAVEPOINT stock_write');return r;}catch(e){await db.query('ROLLBACK TO SAVEPOINT stock_write');throw e;}
}

// ── Categories ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function createCategory(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=m.categoryInput.parse(input);
 const id=await savepoint(db,()=>guarded(async()=>(await db.query<{id:string}>('INSERT INTO stock_category(name,created_by) VALUES($1,$2) RETURNING id',[v.name,user.id])).rows[0].id,{unique:'STOCK_CATEGORY_TAKEN'}));
 await log(db,user,'category.create','stock-category',id,{name:v.name});return {id};
}
export async function updateCategory(db:Queryable,user:Staff,id:string,input:unknown){
 await writer(db,user);const v=m.categoryUpdate.parse(input);
 const r=await savepoint(db,()=>guarded(()=>db.query('UPDATE stock_category SET name=coalesce($2,name),is_active=coalesce($3,is_active),updated_at=now() WHERE id=$1 RETURNING id',[uuid.parse(id),v.name??null,v.isActive??null]),{unique:'STOCK_CATEGORY_TAKEN'}));
 if(!r.rows.length)throw new LabError('NOT_FOUND',404);
 await log(db,user,'category.update','stock-category',id,v);return {id};
}
export async function deleteCategory(db:Queryable,user:Staff,id:string){
 await writer(db,user);
 const r=await savepoint(db,()=>guarded(()=>db.query('DELETE FROM stock_category WHERE id=$1 RETURNING id',[uuid.parse(id)]),{foreign:'STOCK_CATEGORY_IN_USE'}));
 if(!r.rows.length)throw new LabError('NOT_FOUND',404);
 await log(db,user,'category.delete','stock-category',id);return {id};
}

// ── Locations ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function createLocation(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=m.locationInput.parse(input);
 const id=await savepoint(db,()=>guarded(async()=>(await db.query<{id:string}>('INSERT INTO stock_location(code,name,storage_condition,created_by) VALUES($1,$2,$3,$4) RETURNING id',[v.code,v.name,v.storageCondition,user.id])).rows[0].id,{unique:'STOCK_LOCATION_CODE_TAKEN'}));
 await log(db,user,'location.create','stock-location',id,v);return {id};
}
export async function updateLocation(db:Queryable,user:Staff,id:string,input:unknown){
 await writer(db,user);const v=m.locationUpdate.parse(input);
 const r=await savepoint(db,()=>guarded(()=>db.query(`UPDATE stock_location SET code=coalesce($2,code),name=coalesce($3,name),storage_condition=CASE WHEN $4 THEN $5 ELSE storage_condition END,
  is_active=coalesce($6,is_active),updated_at=now() WHERE id=$1 RETURNING id`,[uuid.parse(id),v.code??null,v.name??null,v.storageCondition!==undefined,v.storageCondition??null,v.isActive??null]),{unique:'STOCK_LOCATION_CODE_TAKEN'}));
 if(!r.rows.length)throw new LabError('NOT_FOUND',404);
 await log(db,user,'location.update','stock-location',id,v);return {id};
}
export async function deleteLocation(db:Queryable,user:Staff,id:string){
 await writer(db,user);
 // Photos of the location go with it (ON DELETE CASCADE); a location with movements cannot be deleted (BM: deactivate instead).
 const r=await savepoint(db,()=>guarded(()=>db.query('DELETE FROM stock_location WHERE id=$1 RETURNING id',[uuid.parse(id)]),{foreign:'STOCK_LOCATION_IN_USE'}));
 if(!r.rows.length)throw new LabError('NOT_FOUND',404);
 await log(db,user,'location.delete','stock-location',id);return {id};
}

// ── Items ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function assertActiveCategory(db:Queryable,categoryId:string){
 if(!(await db.query('SELECT 1 FROM stock_category WHERE id=$1 AND is_active',[categoryId])).rows.length)throw new LabError('STOCK_CATEGORY_NOT_FOUND',400);
}
const assertTracking=(trackLot:boolean,trackExpiry:boolean)=>{if(trackExpiry&&!trackLot)throw new LabError('STOCK_EXPIRY_NEEDS_LOT',400);};
async function replaceLinks(db:Queryable,user:Staff,itemId:string,table:'stock_item_location'|'stock_item_vendor',column:'location_id'|'vendor_id',master:'stock_location'|'stock_vendor',values:string[]|undefined){
 if(values===undefined)return;
 const unique=[...new Set(values)];
 if(unique.length&&(await db.query(`SELECT id FROM ${master} WHERE id=ANY($1::uuid[])`,[unique])).rows.length!==unique.length)throw new LabError(master==='stock_location'?'STOCK_LOCATION_NOT_FOUND':'STOCK_VENDOR_NOT_FOUND',400);
 await db.query(`DELETE FROM ${table} WHERE item_id=$1`,[itemId]);
 for(const v of unique)await db.query(`INSERT INTO ${table}(item_id,${column},created_by) VALUES($1,$2,$3)`,[itemId,v,user.id]);
}
export async function createItem(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=m.itemInput.parse(input);
 assertTracking(v.trackLot,v.trackExpiry);await assertActiveCategory(db,v.categoryId);
 const id=await savepoint(db,()=>guarded(async()=>(await db.query<{id:string}>(`INSERT INTO stock_item(item_code,name,category_id,unit,minimum_stock,expiry_warning_days,default_issue_qty,storage_condition,catalog_no,manufacturer,track_lot,track_expiry,created_by)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,[v.itemCode,v.name,v.categoryId,v.unit,v.minimumStock,v.expiryWarningDays,v.defaultIssueQty,v.storageCondition,v.catalogNo,v.manufacturer,v.trackLot,v.trackExpiry,user.id])).rows[0].id,{unique:'STOCK_ITEM_CODE_TAKEN'}));
 await replaceLinks(db,user,id,'stock_item_location','location_id','stock_location',v.locationIds);
 await replaceLinks(db,user,id,'stock_item_vendor','vendor_id','stock_vendor',v.vendorIds);
 await log(db,user,'item.create','stock-item',id,v);return {id};
}
const ITEM_COLUMNS:Record<string,string>={itemCode:'item_code',name:'name',categoryId:'category_id',unit:'unit',minimumStock:'minimum_stock',expiryWarningDays:'expiry_warning_days',
 defaultIssueQty:'default_issue_qty',storageCondition:'storage_condition',catalogNo:'catalog_no',manufacturer:'manufacturer',trackLot:'track_lot',trackExpiry:'track_expiry',isActive:'is_active'};
export async function updateItem(db:Queryable,user:Staff,id:string,input:unknown){
 await writer(db,user);const v=m.itemUpdate.parse(input);const itemId=uuid.parse(id);
 const current=(await db.query<{track_lot:boolean;track_expiry:boolean}>('SELECT track_lot,track_expiry FROM stock_item WHERE id=$1 FOR UPDATE',[itemId])).rows[0];
 if(!current)throw new LabError('NOT_FOUND',404);
 const trackLot=v.trackLot??current.track_lot,trackExpiry=v.trackExpiry??current.track_expiry;
 assertTracking(trackLot,trackExpiry);
 if(v.categoryId)await assertActiveCategory(db,v.categoryId);
 if(trackLot!==current.track_lot||trackExpiry!==current.track_expiry){
  if((await db.query('SELECT 1 FROM stock_movement_line m JOIN stock_lot l ON l.id=m.lot_id WHERE l.item_id=$1 LIMIT 1',[itemId])).rows.length)throw new LabError('STOCK_TRACKING_LOCKED',409);
 }
 const sets:string[]=[],params:unknown[]=[itemId];
 for(const [k,col] of Object.entries(ITEM_COLUMNS)){const value=(v as Record<string,unknown>)[k];if(value!==undefined){params.push(value);sets.push(`${col}=$${params.length}`);}}
 sets.push('updated_at=now()');
 await savepoint(db,()=>guarded(()=>db.query(`UPDATE stock_item SET ${sets.join(',')} WHERE id=$1`,params),{unique:'STOCK_ITEM_CODE_TAKEN'}));
 await replaceLinks(db,user,itemId,'stock_item_location','location_id','stock_location',v.locationIds);
 await replaceLinks(db,user,itemId,'stock_item_vendor','vendor_id','stock_vendor',v.vendorIds);
 await log(db,user,'item.update','stock-item',itemId,v);return {id:itemId};
}
export async function deleteItem(db:Queryable,user:Staff,id:string){
 await writer(db,user);const itemId=uuid.parse(id);
 // BM deleteItem: an item whose lots are used by the ledger cannot be deleted; deactivate it instead.
 if((await db.query('SELECT 1 FROM stock_lot WHERE item_id=$1 LIMIT 1',[itemId])).rows.length)throw new LabError('STOCK_ITEM_IN_USE',409);
 const r=await savepoint(db,()=>guarded(()=>db.query('DELETE FROM stock_item WHERE id=$1 RETURNING id',[itemId]),{foreign:'STOCK_ITEM_IN_USE'}));
 if(!r.rows.length)throw new LabError('NOT_FOUND',404);
 await log(db,user,'item.delete','stock-item',itemId);return {id:itemId};
}

// ── Vendors (BM create_bm_vendor / update_bm_vendor / set_bm_vendor_active) ──────────────────────────────────────────────
export type StockVendor={id:string;code:string;name:string;legalName:string|null;taxId:string|null;taxBranchCode:string;address:string|null;contactPerson:string|null;
 phone:string|null;email:string|null;note:string|null;isActive:boolean;updatedAt:string;itemCount:number};
export async function listVendors(db:Queryable,user:Staff):Promise<StockVendor[]>{
 await reader(db,user);
 return (await db.query<Row>(`SELECT v.*,(SELECT count(*)::int FROM stock_item_vendor iv WHERE iv.vendor_id=v.id) item_count FROM stock_vendor v ORDER BY v.code`)).rows.map(r=>({
  id:s(r.id),code:s(r.code),name:s(r.name),legalName:ns(r.legal_name),taxId:ns(r.tax_id),taxBranchCode:s(r.tax_branch_code),address:ns(r.address),contactPerson:ns(r.contact_person),
  phone:ns(r.phone),email:ns(r.email),note:ns(r.note),isActive:Boolean(r.is_active),updatedAt:s(r.updated_at),itemCount:n(r.item_count)}));
}
async function assertVendorUnique(db:Queryable,id:string|null,name:string,taxId:string|null,branch:string){
 if((await db.query('SELECT 1 FROM stock_vendor WHERE lower(btrim(name))=lower($1) AND id IS DISTINCT FROM $2::uuid',[name,id])).rows.length)throw new LabError('STOCK_VENDOR_NAME_TAKEN',409);
 if(taxId&&(await db.query('SELECT 1 FROM stock_vendor WHERE tax_id=$1 AND tax_branch_code=$2 AND id IS DISTINCT FROM $3::uuid',[taxId,branch,id])).rows.length)throw new LabError('STOCK_VENDOR_TAX_TAKEN',409);
}
export async function createVendor(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=m.vendorInput.parse(input);const branch=v.taxBranchCode??'00000';
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended('stock_vendor',0))");
 await assertVendorUnique(db,null,v.name,v.taxId,branch);
 const r=(await db.query<{id:string;code:string}>(`INSERT INTO stock_vendor(name,legal_name,tax_id,tax_branch_code,address,contact_person,phone,email,note,created_by,updated_by)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING id,code`,[v.name,v.legalName,v.taxId,branch,v.address,v.contactPerson,v.phone,v.email,v.note,user.id])).rows[0];
 await log(db,user,'vendor.create','stock-vendor',r.id,{code:r.code,name:v.name});return r;
}
const VENDOR_COLUMNS:Record<string,string>={name:'name',legalName:'legal_name',taxId:'tax_id',taxBranchCode:'tax_branch_code',address:'address',contactPerson:'contact_person',phone:'phone',email:'email',note:'note'};
export async function updateVendor(db:Queryable,user:Staff,id:string,input:unknown){
 await writer(db,user);const v=m.vendorUpdate.parse(input);const vendorId=uuid.parse(id);
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended('stock_vendor',0))");
 const old=(await db.query<{name:string;tax_id:string|null;tax_branch_code:string;updated_at:Date}>('SELECT name,tax_id,tax_branch_code,updated_at FROM stock_vendor WHERE id=$1 FOR UPDATE',[vendorId])).rows[0];
 if(!old)throw new LabError('NOT_FOUND',404);
 // BM_STALE_DATA: someone saved the vendor after this form was opened.
 if(new Date(old.updated_at).toISOString()!==new Date(v.expectedUpdatedAt).toISOString())throw new LabError('STALE_VERSION',409);
 const branch=v.taxBranchCode===undefined?old.tax_branch_code:v.taxBranchCode??'00000';
 await assertVendorUnique(db,vendorId,v.name??old.name,v.taxId===undefined?old.tax_id:v.taxId,branch);
 const sets:string[]=[],params:unknown[]=[vendorId,user.id];
 for(const [k,col] of Object.entries(VENDOR_COLUMNS)){let value=(v as Record<string,unknown>)[k];if(value===undefined)continue;if(k==='taxBranchCode')value=value??'00000';params.push(value);sets.push(`${col}=$${params.length}`);}
 await db.query(`UPDATE stock_vendor SET ${[...sets,'updated_by=$2','updated_at=clock_timestamp()'].join(',')} WHERE id=$1`,params);
 await log(db,user,'vendor.update','stock-vendor',vendorId,{before:old,keys:Object.keys(v).filter(k=>k!=='expectedUpdatedAt')});return {id:vendorId};
}
export async function setVendorActive(db:Queryable,user:Staff,id:string,input:unknown){
 await writer(db,user);const v=m.vendorActive.parse(input);const vendorId=uuid.parse(id);
 const current=(await db.query<{is_active:boolean}>('SELECT is_active FROM stock_vendor WHERE id=$1 FOR UPDATE',[vendorId])).rows[0];
 if(!current)throw new LabError('NOT_FOUND',404);
 if(current.is_active===v.isActive)return {id:vendorId};
 if(!v.isActive&&!v.note)throw new LabError('STOCK_REASON_REQUIRED',422);
 await db.query('UPDATE stock_vendor SET is_active=$2,updated_by=$3,updated_at=clock_timestamp() WHERE id=$1',[vendorId,v.isActive,user.id]);
 await log(db,user,v.isActive?'vendor.activate':'vendor.deactivate','stock-vendor',vendorId,{note:v.note});return {id:vendorId};
}

// ── Ledger (BM receiveStock / issueStock / moveStock / adjustStock / reverseStockTransaction / updateStockLot) ───────────
const txId=async(db:Queryable,sql:string,params:unknown[])=>Object.values((await db.query<Row>(sql,params)).rows[0])[0] as string;
export async function receiveStock(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=m.receiveInput.parse(input);
 const id=await txId(db,'SELECT stock_receive($1,$2,$3,$4,$5,$6,$7,$8)',[v.itemId,v.lotNumber,v.expiryDate,v.quantity,v.locationId,v.reference,v.note,user.id]);
 await log(db,user,'stock.receive','stock-transaction',id,v);return {transactionId:id};
}
export async function issueStock(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=m.issueInput.parse(input);
 const id=await txId(db,'SELECT stock_issue($1,$2,$3,$4,$5,$6,$7,$8,$9)',[v.lotId,v.locationId,v.quantity,v.purpose,v.reference,v.note,v.overrideReason,v.expiredConfirmed,user.id]);
 await log(db,user,'stock.issue','stock-transaction',id,v);return {transactionId:id};
}
export async function moveStock(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=m.moveInput.parse(input);
 const id=await txId(db,'SELECT stock_move($1,$2,$3,$4,$5,$6,$7)',[v.lotId,v.fromLocationId,v.toLocationId,v.quantity,v.reference,v.note,user.id]);
 await log(db,user,'stock.move','stock-transaction',id,v);return {transactionId:id};
}
export async function adjustStock(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=m.adjustInput.parse(input);
 const id=await txId(db,'SELECT stock_adjust($1,$2,$3,$4,$5,$6)',[v.lotId,v.locationId,v.quantity,v.reference,v.note,user.id]);
 await log(db,user,'stock.adjust','stock-transaction',id,v);return {transactionId:id};
}
export async function reverseTransaction(db:Queryable,user:Staff,transactionId:string,input:unknown){
 await writer(db,user);const v=m.reverseInput.parse(input);const source=uuid.parse(transactionId);
 const id=await txId(db,'SELECT stock_reverse($1,$2,$3)',[source,v.reason,user.id]);
 await log(db,user,'stock.reverse','stock-transaction',id,{sourceTransactionId:source,reason:v.reason});return {transactionId:id};
}
export async function updateLot(db:Queryable,user:Staff,lotId:string,input:unknown){
 await writer(db,user);const v=m.lotUpdate.parse(input);const lot=uuid.parse(lotId);
 const before=(await db.query<{r:{lotNumber:string;expiryDate:string|null}|null}>('SELECT stock_update_lot($1,$2,$3,$4,$5) r',[lot,v.lotNumber,v.expiryDate,v.reason,user.id])).rows[0].r;
 if(before)await log(db,user,'stock.lot.update','stock-lot',lot,{before,after:{lotNumber:v.lotNumber,expiryDate:v.expiryDate},reason:v.reason});
 return {lotId:lot,changed:!!before};
}
/** BM discardExpiredLot: every remaining unit of an expired lot is issued with the purpose "ทิ้ง — หมดอายุ", one issue per
 *  location through the normal issue function. In NIPT the whole write-off is one database transaction. */
export async function discardExpiredLot(db:Queryable,user:Staff,lotId:string,input:unknown){
 await writer(db,user);const v=m.discardInput.parse(input);const lot=uuid.parse(lotId);
 const row=(await db.query<{lot_number:string;expiry_date:string|null;expiry_warning_days:number}>('SELECT l.lot_number,l.expiry_date::text expiry_date,i.expiry_warning_days FROM stock_lot l JOIN stock_item i ON i.id=l.item_id WHERE l.id=$1',[lot])).rows[0];
 if(!row)throw new LabError('NOT_FOUND',404);
 if(getExpiryState(row.expiry_date,row.expiry_warning_days)!=='expired')throw new LabError('STOCK_LOT_NOT_EXPIRED',409,{lotNumber:row.lot_number});
 const balances=(await db.query<{location_id:string;on_hand:string}>('SELECT location_id,on_hand FROM stock_lot_location_balance WHERE lot_id=$1 AND on_hand>0 ORDER BY location_id',[lot])).rows;
 if(!balances.length)throw new LabError('STOCK_LOT_EMPTY',409,{lotNumber:row.lot_number});
 const results:{locationId:string;quantity:number;transactionId:string}[]=[];
 for(const b of balances){
  const id=await txId(db,'SELECT stock_issue($1,$2,$3,$4,NULL,$5,$6,true,$7)',[lot,b.location_id,b.on_hand,EXPIRED_DISCARD_PURPOSE,v.note,EXPIRED_DISCARD_OVERRIDE,user.id]);
  await log(db,user,'stock.discardExpired','stock-transaction',id,{lotId:lot,lotNumber:row.lot_number,locationId:b.location_id,quantity:Number(b.on_hand),note:v.note});
  results.push({locationId:b.location_id,quantity:Number(b.on_hand),transactionId:id});
 }
 return {results};
}
