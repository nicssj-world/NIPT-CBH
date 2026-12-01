import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {LabError,assertSession,audit,need,uuid,type Staff} from '../lab/core';
import {isoDate} from '../domain/thai-date';
import {ACCEPTANCE_REASON_CODES,ASSESSMENT_REASON_CODES,ISSUE_MANUAL_CANCEL_REASONS,ISSUE_RESOLUTION_ACTIONS,VENDOR_ISSUE_TYPES,
 remainingShelfLife,torExpiryCompliance,type TorExpiryCompliance} from './vendor-vocab';
import {listEvidence,type IssueEvidence} from './issue-evidence';
import {listSupplierCodes,type SupplierItemCode} from './supplier-codes';

// รับของแบบใบส่งของ (Owner 2026-12-01, round S2): port of Stock-BM lib/server/receiving.ts. Drafts (invoice, receipt and their
// lines) are written here; confirming, the assessment, closing short and vendor issues run in the stock_* database functions
// (migration 238). LAB_STAFF does everything (Owner 2026-12-01).

type Row=Record<string,unknown>;
const s=(v:unknown)=>typeof v==='string'?v:v instanceof Date?v.toISOString():v==null?'':String(v);
const ns=(v:unknown)=>v==null?null:s(v);
const n=(v:unknown)=>Number(v??0);
const nn=(v:unknown)=>v==null?null:Number(v);
const text=(max:number)=>z.string().max(max).transform(v=>v.trim()).refine(v=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v),'TEXT_INVALID');
const opt=(max:number)=>text(max).nullish().transform(v=>v?v:null);
const qty=z.number().finite().positive().max(1e9);

async function writer(db:Queryable,user:Staff){await assertSession(db,user);need(user,'stock.write');}
async function reader(db:Queryable,user:Staff){await assertSession(db,user);need(user,'stock.read','read');}
async function log(db:Queryable,user:Staff,action:string,entityType:string,entityId:string|null,detail:Record<string,unknown>={}){
 await db.query('INSERT INTO stock_audit_log(actor_id,action,entity_type,entity_id,detail) VALUES($1,$2,$3,$4,$5)',[user.id,action,entityType,entityId,JSON.stringify(detail)]);
 await audit(db,user,'STOCK_'+action.replace(/^receiving\./,'').replace(/[.-]/g,'_').toUpperCase(),entityType.replaceAll('-','_'),entityId??undefined);
}
const bkkToday=async(db:Queryable)=>(await db.query<{d:string}>("SELECT ((now() AT TIME ZONE 'Asia/Bangkok')::date)::text d")).rows[0].d;

// ── Types returned to the page ─────────────────────────────────────────────────────────────────────────────────────
export type InvoiceLine={id:string;lineNo:number;stockItemId:string|null;catalogNoText:string|null;descriptionText:string|null;expectedQty:number;receivedQty:number;closureState:'open'|'complete'|'short_closed'|'cancelled';shortReasonNote:string|null};
export type Invoice={id:string;vendorId:string;invoiceNo:string|null;invoiceDate:string|null;status:'draft'|'open'|'closed'|'cancelled';closedAt:string|null;closedShortAt:string|null;closedShortReason:string|null;note:string|null;createdAt:string;lines:InvoiceLine[]};
export type ReceiptLine={id:string;lineNo:number;invoiceLineId:string|null;stockItemId:string;stockLotId:string|null;lotNumber:string|null;expiryDate:string|null;locationId:string;expectedQty:number|null;receivedQty:number;
 torExpiryCompliance:TorExpiryCompliance;remainingShelfLifeDays:number|null;receiptDecision:'accepted'|'accepted_with_justification';acceptanceReasonCode:string|null;acceptanceReasonNote:string|null};
export type Assessment={id:string;receiptId:string;vendorId:string;status:'pending'|'completed';productCondition:'normal'|'abnormal'|null;documentation:'complete'|'incomplete'|null;itemCorrectness:'correct'|'problem'|null;
 coldChainApplicable:boolean|null;coldChainCondition:'appropriate'|'inappropriate'|null;hasComplaint:boolean|null;note:string|null;reasonCodes:string[];otherReasonDetail:string|null;
 acceptanceDecision:string|null;assessedByName:string|null;assessedAt:string|null;revisionCount:number};
export type Receipt={id:string;receiptNo:string|null;source:'manual'|'scan'|'import';eventNumber:string|null;invoiceId:string|null;vendorId:string;receivedDate:string;receivedByName:string;status:'draft'|'confirmed'|'cancelled';
 confirmedAt:string|null;note:string|null;createdAt:string;lines:ReceiptLine[];assessment:Assessment|null};
export type ReceivingWorkspace={vendors:{id:string;code:string;name:string;isActive:boolean}[];invoices:Invoice[];receipts:Receipt[];
 items:{id:string;itemCode:string;name:string;unit:string;trackLot:boolean;trackExpiry:boolean;catalogNo:string|null;vendorIds:string[];locationIds:string[];lots:{id:string;lotNumber:string;expiryDate:string|null}[]}[];
 locations:{id:string;code:string;name:string}[];today:string;supplierCodes:SupplierItemCode[]};

/** Everything the receiving page needs: vendors, open and recent invoices, recent receipts with their assessment, active items with their lots. */
export async function receivingWorkspace(db:Queryable,user:Staff,options:{receiptLimit?:number}={}):Promise<ReceivingWorkspace>{
 await reader(db,user);
 const q=async(sql:string,p:unknown[]=[])=>(await db.query<Row>(sql,p)).rows;
 const vendors=(await q('SELECT id,code,name,is_active FROM stock_vendor ORDER BY code')).map(r=>({id:s(r.id),code:s(r.code),name:s(r.name),isActive:Boolean(r.is_active)}));
 const invoiceRows=await q(`SELECT *,invoice_date::text invoice_date FROM stock_invoice WHERE status IN ('draft','open') OR created_at>now()-interval '400 days' ORDER BY created_at DESC LIMIT 300`);
 const invIds=invoiceRows.map(r=>s(r.id));
 const lineRows=invIds.length?await q('SELECT l.*,stock_invoice_line_received(l.id) received FROM stock_invoice_line l WHERE l.invoice_id=ANY($1::uuid[]) ORDER BY l.sort_order,l.line_no',[invIds]):[];
 const linesBy=new Map<string,InvoiceLine[]>();
 for(const r of lineRows){const l:InvoiceLine={id:s(r.id),lineNo:n(r.line_no),stockItemId:ns(r.stock_item_id),catalogNoText:ns(r.catalog_no_text),descriptionText:ns(r.description_text),expectedQty:n(r.expected_qty),
  receivedQty:n(r.received),closureState:s(r.closure_state) as InvoiceLine['closureState'],shortReasonNote:ns(r.short_reason_note)};linesBy.set(s(r.invoice_id),[...(linesBy.get(s(r.invoice_id))??[]),l]);}
 const invoices:Invoice[]=invoiceRows.map(r=>({id:s(r.id),vendorId:s(r.vendor_id),invoiceNo:ns(r.invoice_no),invoiceDate:r.invoice_date==null?null:s(r.invoice_date).slice(0,10),status:s(r.status) as Invoice['status'],
  closedAt:ns(r.closed_at),closedShortAt:ns(r.closed_short_at),closedShortReason:ns(r.closed_short_reason),note:ns(r.note),createdAt:s(r.created_at),lines:linesBy.get(s(r.id))??[]}));
 const receipts=await receiptsWhere(db,"r.status='draft' OR r.id IN (SELECT id FROM stock_receipt ORDER BY created_at DESC LIMIT $1) OR EXISTS(SELECT 1 FROM stock_receipt_assessment a WHERE a.receipt_id=r.id AND a.status='pending')",[options.receiptLimit??200]);
 const items=await q(`SELECT i.id,i.item_code,i.name,i.unit,i.track_lot,i.track_expiry,i.catalog_no,
  coalesce((SELECT array_agg(vendor_id::text) FROM stock_item_vendor WHERE item_id=i.id),'{}') vendor_ids,coalesce((SELECT array_agg(location_id::text) FROM stock_item_location WHERE item_id=i.id),'{}') location_ids,
  coalesce((SELECT jsonb_agg(jsonb_build_object('id',l.id,'lotNumber',l.lot_number,'expiryDate',l.expiry_date::text) ORDER BY l.created_at DESC) FROM stock_lot l WHERE l.item_id=i.id),'[]') lots
  FROM stock_item i WHERE i.is_active ORDER BY i.item_code`);
 const locations=(await q('SELECT id,code,name FROM stock_location WHERE is_active ORDER BY code')).map(r=>({id:s(r.id),code:s(r.code),name:s(r.name)}));
 return {vendors,invoices,receipts,items:items.map(r=>({id:s(r.id),itemCode:s(r.item_code),name:s(r.name),unit:s(r.unit),trackLot:Boolean(r.track_lot),trackExpiry:Boolean(r.track_expiry),catalogNo:ns(r.catalog_no),
  vendorIds:(r.vendor_ids as string[])??[],locationIds:(r.location_ids as string[])??[],lots:(r.lots as {id:string;lotNumber:string;expiryDate:string|null}[])??[]})),locations,today:await bkkToday(db),supplierCodes:await listSupplierCodes(db)};
}
/** Receipts with their lines, event number and assessment; `where` filters stock_receipt r. */
export async function receiptsWhere(db:Queryable,where:string,params:unknown[]):Promise<Receipt[]>{
 const rows=(await db.query<Row>(`SELECT r.*,r.received_date::text received_date,e.event_number,u.display_name received_by_name FROM stock_receipt r JOIN app_user u ON u.id=r.received_by
  LEFT JOIN stock_receipt_event_number e ON e.receipt_id=r.id WHERE ${where} ORDER BY r.received_date DESC,r.created_at DESC`,params)).rows;
 const ids=rows.map(r=>s(r.id));if(!ids.length)return [];
 const lineRows=(await db.query<Row>('SELECT *,expiry_date::text expiry_date FROM stock_receipt_line WHERE receipt_id=ANY($1::uuid[]) ORDER BY sort_order,line_no',[ids])).rows;
 const aRows=(await db.query<Row>(`SELECT a.*,u.display_name assessed_by_name,(SELECT count(*)::int FROM stock_receipt_assessment_revision v WHERE v.assessment_id=a.id) revisions
  FROM stock_receipt_assessment a LEFT JOIN app_user u ON u.id=a.assessed_by WHERE a.receipt_id=ANY($1::uuid[])`,[ids])).rows;
 const lines=new Map<string,ReceiptLine[]>();
 for(const r of lineRows){const l:ReceiptLine={id:s(r.id),lineNo:n(r.line_no),invoiceLineId:ns(r.invoice_line_id),stockItemId:s(r.stock_item_id),stockLotId:ns(r.stock_lot_id),lotNumber:ns(r.lot_number),
  expiryDate:r.expiry_date==null?null:s(r.expiry_date).slice(0,10),locationId:s(r.location_id),expectedQty:nn(r.expected_qty),receivedQty:n(r.received_qty),torExpiryCompliance:s(r.tor_expiry_compliance) as TorExpiryCompliance,
  remainingShelfLifeDays:nn(r.remaining_shelf_life_days),receiptDecision:s(r.receipt_decision) as ReceiptLine['receiptDecision'],acceptanceReasonCode:ns(r.acceptance_reason_code),acceptanceReasonNote:ns(r.acceptance_reason_note)};
  lines.set(s(r.receipt_id),[...(lines.get(s(r.receipt_id))??[]),l]);}
 const assessments=new Map(aRows.map(r=>[s(r.receipt_id),{id:s(r.id),receiptId:s(r.receipt_id),vendorId:s(r.vendor_id),status:s(r.status) as Assessment['status'],
  productCondition:ns(r.product_condition) as Assessment['productCondition'],documentation:ns(r.documentation) as Assessment['documentation'],itemCorrectness:ns(r.item_correctness) as Assessment['itemCorrectness'],
  coldChainApplicable:r.cold_chain_applicable==null?null:Boolean(r.cold_chain_applicable),coldChainCondition:ns(r.cold_chain_condition) as Assessment['coldChainCondition'],hasComplaint:r.has_complaint==null?null:Boolean(r.has_complaint),
  note:ns(r.note),reasonCodes:(r.reason_codes as string[])??[],otherReasonDetail:ns(r.other_reason_detail),acceptanceDecision:ns(r.acceptance_decision),assessedByName:ns(r.assessed_by_name),assessedAt:ns(r.assessed_at),revisionCount:n(r.revisions)} as Assessment]));
 return rows.map(r=>({id:s(r.id),receiptNo:ns(r.receipt_no),source:(s(r.source)||'manual') as Receipt['source'],eventNumber:ns(r.event_number),invoiceId:ns(r.invoice_id),vendorId:s(r.vendor_id),receivedDate:s(r.received_date).slice(0,10),receivedByName:s(r.received_by_name),
  status:s(r.status) as Receipt['status'],confirmedAt:ns(r.confirmed_at),note:ns(r.note),createdAt:s(r.created_at),lines:lines.get(s(r.id))??[],assessment:assessments.get(s(r.id))??null}));
}

// ── Invoices ───────────────────────────────────────────────────────────────────────────────────────────────────────
const invoiceLineInput=z.strictObject({stockItemId:uuid.nullish().transform(v=>v??null),catalogNoText:opt(120),descriptionText:opt(300),expectedQty:qty});
export const invoiceInput=z.strictObject({vendorId:uuid,invoiceNo:opt(100),invoiceDate:isoDate.nullish().transform(v=>v??null),note:opt(1000),lines:z.array(invoiceLineInput).min(1).max(200)});
export async function createInvoice(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=invoiceInput.parse(input);
 if(!(await db.query('SELECT 1 FROM stock_vendor WHERE id=$1 AND is_active',[v.vendorId])).rows.length)throw new LabError('STOCK_VENDOR_NOT_FOUND',400);
 await db.query('SAVEPOINT stock_invoice');
 let id:string;
 try{id=(await db.query<{id:string}>("INSERT INTO stock_invoice(vendor_id,invoice_no,invoice_date,status,note,created_by) VALUES($1,$2,$3,'open',$4,$5) RETURNING id",[v.vendorId,v.invoiceNo,v.invoiceDate,v.note,user.id])).rows[0].id;
  await db.query('RELEASE SAVEPOINT stock_invoice');}
 catch(e){await db.query('ROLLBACK TO SAVEPOINT stock_invoice');if((e as {code?:string}).code==='23505')throw new LabError('STOCK_INVOICE_NO_TAKEN',409);throw e;}
 for(const [i,l] of v.lines.entries())await db.query('INSERT INTO stock_invoice_line(invoice_id,line_no,stock_item_id,catalog_no_text,description_text,expected_qty,sort_order) VALUES($1,$2,$3,$4,$5,$6,$2)',[id,i+1,l.stockItemId,l.catalogNoText,l.descriptionText,l.expectedQty]);
 await log(db,user,'receiving.invoice.create','stock-invoice',id,{vendorId:v.vendorId,invoiceNo:v.invoiceNo,lines:v.lines.length});
 return {invoiceId:id};
}
/** Corrects a line's expected quantity (refused once receiving of the line has started, BM P-07) or cancels the line / the invoice. */
export const invoiceLineUpdate=z.strictObject({expectedQty:qty.optional(),cancel:z.literal(true).optional()});
export async function updateInvoiceLine(db:Queryable,user:Staff,lineId:string,input:unknown){
 await writer(db,user);const v=invoiceLineUpdate.parse(input);const id=uuid.parse(lineId);
 const cur=(await db.query<{invoice_id:string}>('SELECT invoice_id FROM stock_invoice_line WHERE id=$1 FOR UPDATE',[id])).rows[0];
 if(!cur)throw new LabError('NOT_FOUND',404);
 if(v.cancel&&(await db.query('SELECT 1 FROM stock_receipt_line WHERE invoice_line_id=$1',[id])).rows.length)throw new LabError('STOCK_INVOICE_LINE_STARTED',409);
 await db.query(`UPDATE stock_invoice_line SET expected_qty=coalesce($2,expected_qty),closure_state=CASE WHEN $3 THEN 'cancelled' ELSE closure_state END WHERE id=$1`,[id,v.expectedQty??null,!!v.cancel]);
 await log(db,user,'receiving.invoiceLine.update','stock-invoice-line',id,{invoiceId:cur.invoice_id,...v});
 return {lineId:id};
}
export async function cancelInvoice(db:Queryable,user:Staff,invoiceId:string){
 await writer(db,user);const id=uuid.parse(invoiceId);
 if((await db.query("SELECT 1 FROM stock_receipt WHERE invoice_id=$1 AND status<>'cancelled'",[id])).rows.length)throw new LabError('STOCK_INVOICE_HAS_RECEIPTS',409);
 const r=await db.query("UPDATE stock_invoice SET status='cancelled',updated_at=now() WHERE id=$1 RETURNING id",[id]);
 if(!r.rows.length)throw new LabError('NOT_FOUND',404);
 await log(db,user,'receiving.invoice.cancel','stock-invoice',id);
 return {invoiceId:id};
}
export async function closeInvoiceShort(db:Queryable,user:Staff,invoiceId:string,input:unknown){
 await writer(db,user);const v=z.strictObject({reason:text(1000).pipe(z.string().min(1))}).parse(input);
 await db.query('SELECT stock_close_invoice_short($1,$2,$3)',[user.id,uuid.parse(invoiceId),v.reason]);
 await audit(db,user,'STOCK_INVOICE_CLOSE_SHORT','stock_invoice',invoiceId);
 return {invoiceId};
}

// ── Receipts ───────────────────────────────────────────────────────────────────────────────────────────────────────
const lineBarcode=z.strictObject({raw:z.string().min(1).max(4000),symbology:z.string().max(20).nullish().transform(v=>v??null),standard:z.enum(['gs1','hibc']).nullish().transform(v=>v??null),
 gtin:z.string().max(20).nullish().transform(v=>v??null),lot:z.string().max(120).nullish().transform(v=>v??null),expiry:isoDate.nullish().transform(v=>v??null),manufactureDate:isoDate.nullish().transform(v=>v??null),
 bestBefore:isoDate.nullish().transform(v=>v??null),additionalProductId:z.string().max(60).nullish().transform(v=>v??null),serial:z.string().max(60).nullish().transform(v=>v??null)});
const receiptLineInput=z.strictObject({barcode:lineBarcode.nullish().transform(v=>v??null),invoiceLineId:uuid.nullish().transform(v=>v??null),stockItemId:uuid,stockLotId:uuid.nullish().transform(v=>v??null),lotNumber:opt(120),
 expiryDate:isoDate.nullish().transform(v=>v??null),locationId:uuid,receivedQty:qty,
 /** Supplier Bill (S4): with no invoice line, the Bill quantity is the expected quantity for the LOT (BM receive-wizard). */
 expectedQty:qty.nullish().transform(v=>v??null),acceptanceReasonCode:z.enum(ACCEPTANCE_REASON_CODES).nullish().transform(v=>v??null),acceptanceReasonNote:opt(1000)});
export const receiptInput=z.strictObject({vendorId:uuid,invoiceId:uuid.nullish().transform(v=>v??null),receiptNo:opt(100),receivedDate:isoDate.optional(),note:opt(1000),
 source:z.enum(['manual','scan','import']).optional(),lines:z.array(receiptLineInput).min(1).max(200)});
/** BM assertReceiptInvoiceLinks: a receipt linked to an invoice must match its vendor and lines, and the invoice must be open. */
async function assertInvoiceLinks(db:Queryable,invoiceId:string|null,vendorId:string,lines:{invoiceLineId:string|null;stockItemId:string}[]){
 const linked=[...new Set(lines.map(l=>l.invoiceLineId).filter((x):x is string=>!!x))];
 if(linked.length&&!invoiceId)throw new LabError('STOCK_RECEIPT_INVOICE_REQUIRED',400);
 if(!invoiceId)return new Map<string,{expected:number;item:string|null}>();
 const inv=(await db.query<{vendor_id:string;status:string}>('SELECT vendor_id,status FROM stock_invoice WHERE id=$1',[invoiceId])).rows[0];
 if(!inv)throw new LabError('NOT_FOUND',404);
 if(inv.vendor_id!==vendorId)throw new LabError('STOCK_RECEIPT_INVOICE_VENDOR',409);
 if(['closed','cancelled'].includes(inv.status))throw new LabError('STOCK_INVOICE_NOT_OPEN',409);
 const rows=linked.length?(await db.query<{id:string;invoice_id:string;stock_item_id:string|null;expected_qty:string;closure_state:string}>('SELECT id,invoice_id,stock_item_id,expected_qty,closure_state FROM stock_invoice_line WHERE id=ANY($1::uuid[])',[linked])).rows:[];
 if(rows.length!==linked.length||rows.some(r=>r.invoice_id!==invoiceId||r.closure_state==='cancelled'))throw new LabError('STOCK_RECEIPT_INVOICE_LINE',409);
 for(const r of rows){const want=lines.find(l=>l.invoiceLineId===r.id);if(want&&r.stock_item_id&&want.stockItemId!==r.stock_item_id)throw new LabError('STOCK_RECEIPT_INVOICE_ITEM',409);}
 return new Map(rows.map(r=>[r.id,{expected:Number(r.expected_qty),item:r.stock_item_id}]));
}
/** A draft receipt with its lines. The TOR result and remaining shelf life are worked out here from the receipt date (BM did it in
 *  the browser and checked it on the server); a line that fails TOR needs an acceptance reason. */
export async function createReceiptDraft(db:Queryable,user:Staff,input:unknown){
 await writer(db,user);const v=receiptInput.parse(input);
 if(!(await db.query('SELECT 1 FROM stock_vendor WHERE id=$1 AND is_active',[v.vendorId])).rows.length)throw new LabError('STOCK_VENDOR_NOT_FOUND',400);
 const links=await assertInvoiceLinks(db,v.invoiceId,v.vendorId,v.lines);
 const receivedDate=v.receivedDate??await bkkToday(db);
 if(receivedDate>await bkkToday(db))throw new LabError('STOCK_RECEIVED_DATE_FUTURE',422);
 await db.query('SAVEPOINT stock_receipt');
 let id:string;
 try{id=(await db.query<{id:string}>('INSERT INTO stock_receipt(receipt_no,invoice_id,vendor_id,received_date,received_by,note,created_by,source) VALUES($1,$2,$3,$4,$5,$6,$5,$7) RETURNING id',[v.receiptNo,v.invoiceId,v.vendorId,receivedDate,user.id,v.note,v.source??'manual'])).rows[0].id;
  await db.query('RELEASE SAVEPOINT stock_receipt');}
 catch(e){await db.query('ROLLBACK TO SAVEPOINT stock_receipt');if((e as {code?:string}).code==='23505')throw new LabError('STOCK_RECEIPT_NO_TAKEN',409);throw e;}
 for(const [i,l] of v.lines.entries()){
  const tor=torExpiryCompliance(l.expiryDate,receivedDate);
  if(tor==='not_compliant'&&(!l.acceptanceReasonCode||(l.acceptanceReasonCode==='other'&&!l.acceptanceReasonNote)))throw new LabError('STOCK_TOR_REASON_REQUIRED',422,{line:i+1});
  const lineId=(await db.query<{id:string}>(`INSERT INTO stock_receipt_line(receipt_id,line_no,invoice_line_id,stock_item_id,stock_lot_id,lot_number,expiry_date,location_id,expected_qty,received_qty,
   tor_expiry_compliance,remaining_shelf_life_days,receipt_decision,acceptance_reason_code,acceptance_reason_note,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$2) RETURNING id`,
   [id,i+1,l.invoiceLineId,l.stockItemId,l.stockLotId,l.lotNumber,l.expiryDate,l.locationId,l.invoiceLineId?links.get(l.invoiceLineId)?.expected??null:l.expectedQty,l.receivedQty,
    tor,remainingShelfLife(l.expiryDate,receivedDate),tor==='not_compliant'?'accepted_with_justification':'accepted',tor==='not_compliant'?l.acceptanceReasonCode:null,tor==='not_compliant'?l.acceptanceReasonNote:null])).rows[0].id;
  const b=l.barcode;
  if(b)await db.query(`INSERT INTO stock_receipt_line_barcode(receipt_line_id,barcode_raw,symbology,standard,gtin,lot,expiry,manufacture_date,best_before,additional_product_id,serial)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[lineId,b.raw,b.symbology,b.standard,b.gtin,b.lot,b.expiry,b.manufactureDate,b.bestBefore,b.additionalProductId,b.serial]);
 }
 await log(db,user,'receiving.receipt.create','stock-receipt',id,{vendorId:v.vendorId,invoiceId:v.invoiceId,lines:v.lines.length});
 return {receiptId:id};
}
export async function confirmReceipt(db:Queryable,user:Staff,receiptId:string){
 await writer(db,user);const id=uuid.parse(receiptId);
 const tx=(await db.query<{t:string}>('SELECT stock_confirm_receipt($1,$2) t',[id,user.id])).rows[0].t;
  await log(db,user,'receiving.receipt.confirm','stock-receipt',id,{stockTransactionId:tx});
 // BM confirm_bm_receipt: scanned identifiers are additive evidence — the GTIN becomes an item barcode, the lot (or a non-GS1 code) a lot barcode.
 await db.query(`INSERT INTO stock_item_barcode(item_id,barcode,symbology,standard,created_by)
  SELECT DISTINCT rl.stock_item_id,btrim(b.gtin),b.symbology,b.standard,$2::uuid FROM stock_receipt_line rl JOIN stock_receipt_line_barcode b ON b.receipt_line_id=rl.id
  WHERE rl.receipt_id=$1 AND nullif(btrim(b.gtin),'') IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM stock_item_barcode x WHERE x.barcode=btrim(b.gtin) AND x.item_id<>rl.stock_item_id) ON CONFLICT DO NOTHING`,[id,user.id]);
 await db.query(`INSERT INTO stock_lot_barcode(lot_id,barcode,symbology,standard,raw_payload,created_by)
  SELECT DISTINCT rl.stock_lot_id,coalesce(nullif(btrim(b.lot),''),btrim(b.barcode_raw)),b.symbology,b.standard,b.barcode_raw,$2::uuid FROM stock_receipt_line rl JOIN stock_receipt_line_barcode b ON b.receipt_line_id=rl.id
  WHERE rl.receipt_id=$1 AND rl.stock_lot_id IS NOT NULL AND (nullif(btrim(b.lot),'') IS NOT NULL OR nullif(btrim(b.gtin),'') IS NULL) ON CONFLICT DO NOTHING`,[id,user.id]);
 const r=(await db.query<{event_number:string|null}>('SELECT event_number FROM stock_receipt_event_number WHERE receipt_id=$1',[id])).rows[0];
 return {receiptId:id,transactionId:tx,eventNumber:r?.event_number??null};
}
export async function cancelReceiptDraft(db:Queryable,user:Staff,receiptId:string){
 await writer(db,user);const id=uuid.parse(receiptId);
 const r=await db.query("UPDATE stock_receipt SET status='cancelled',updated_at=now() WHERE id=$1 AND status='draft' RETURNING id",[id]);
 if(!r.rows.length)throw new LabError('STOCK_RECEIPT_NOT_DRAFT',409);
 await log(db,user,'receiving.receipt.cancel','stock-receipt',id);
 return {receiptId:id};
}

// ── Assessment ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const assessmentInput=z.strictObject({productCondition:z.enum(['normal','abnormal']),documentation:z.enum(['complete','incomplete']),itemCorrectness:z.enum(['correct','problem']),
 coldChainApplicable:z.boolean(),coldChainCondition:z.enum(['appropriate','inappropriate']).nullish().transform(v=>v??null),hasComplaint:z.boolean(),note:opt(2000),
 reasonCodes:z.array(z.enum(ASSESSMENT_REASON_CODES)).max(8).default([]),otherReasonDetail:opt(1000)});
export async function completeAssessment(db:Queryable,user:Staff,receiptId:string,input:unknown){
 await writer(db,user);const v=assessmentInput.parse(input);
 const id=(await db.query<{id:string}>('SELECT stock_complete_assessment($1,$2,$3) id',[user.id,uuid.parse(receiptId),JSON.stringify(v)])).rows[0].id;
 await audit(db,user,'STOCK_ASSESSMENT_COMPLETE','stock_receipt_assessment',id);
 return {assessmentId:id};
}
export async function reviseAssessment(db:Queryable,user:Staff,assessmentId:string,input:unknown){
 await writer(db,user);const v=assessmentInput.parse(input);
 await db.query('SELECT stock_revise_assessment($1,$2,$3)',[user.id,uuid.parse(assessmentId),JSON.stringify(v)]);
 await audit(db,user,'STOCK_ASSESSMENT_REVISE','stock_receipt_assessment',assessmentId);
 return {assessmentId};
}

// ── Vendor issues ──────────────────────────────────────────────────────────────────────────────────────────────────
export type VendorIssue={id:string;vendorId:string;invoiceId:string|null;invoiceNo:string|null;receiptId:string|null;eventNumber:string|null;issueType:string;sourceKind:string;description:string;
 status:'open'|'resolved'|'cancelled';resolutionAction:string|null;resolutionNote:string|null;cancelledReason:string|null;cancelledNote:string|null;openedAt:string;openedByName:string;resolvedAt:string|null;cancelledAt:string|null;evidence:IssueEvidence[]};
export async function listVendorIssues(db:Queryable,user:Staff,vendorId:string):Promise<VendorIssue[]>{
 await reader(db,user);
 const rows:VendorIssue[]=(await db.query<Row>(`SELECT i.*,inv.invoice_no,e.event_number,u.display_name opened_by_name FROM stock_vendor_issue i JOIN app_user u ON u.id=i.opened_by
  LEFT JOIN stock_invoice inv ON inv.id=i.invoice_id LEFT JOIN stock_receipt_event_number e ON e.receipt_id=i.receipt_id WHERE i.vendor_id=$1 ORDER BY i.opened_at DESC,i.id`,[uuid.parse(vendorId)])).rows.map(r=>({
  id:s(r.id),vendorId:s(r.vendor_id),invoiceId:ns(r.invoice_id),invoiceNo:ns(r.invoice_no),receiptId:ns(r.receipt_id),eventNumber:ns(r.event_number),issueType:s(r.issue_type),sourceKind:s(r.source_kind),
  description:s(r.description),status:s(r.resolution_status) as VendorIssue['status'],resolutionAction:ns(r.resolution_action),resolutionNote:ns(r.resolution_note),cancelledReason:ns(r.cancelled_reason),
  cancelledNote:ns(r.cancelled_note),openedAt:s(r.opened_at),openedByName:s(r.opened_by_name),resolvedAt:ns(r.resolved_at),cancelledAt:ns(r.cancelled_at),evidence:[]}));
 const evidence=await listEvidence(db,rows.map(r=>r.id));
 for(const r of rows)r.evidence=evidence.filter(e=>e.issueId===r.id);
 return rows;
}
export const issueOpenInput=z.strictObject({issueType:z.enum(VENDOR_ISSUE_TYPES),description:text(2000).pipe(z.string().min(1)),receiptId:uuid.nullish().transform(v=>v??null),invoiceId:uuid.nullish().transform(v=>v??null)});
export async function openVendorIssue(db:Queryable,user:Staff,vendorId:string,input:unknown){
 await writer(db,user);const v=issueOpenInput.parse(input);
 const id=(await db.query<{id:string}>('SELECT stock_open_vendor_issue($1,$2,$3,$4,$5,$6) id',[user.id,uuid.parse(vendorId),v.issueType,v.description,v.receiptId,v.invoiceId])).rows[0].id;
 await audit(db,user,'STOCK_VENDOR_ISSUE_OPEN','stock_vendor_issue',id);
 return {issueId:id};
}
export const issueUpdateInput=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('resolve'),resolutionAction:z.enum(ISSUE_RESOLUTION_ACTIONS),note:text(2000).pipe(z.string().min(1))}),
 z.strictObject({action:z.literal('cancel'),reason:z.enum(ISSUE_MANUAL_CANCEL_REASONS),note:opt(2000)})]);
export async function updateVendorIssue(db:Queryable,user:Staff,vendorId:string,issueId:string,input:unknown){
 await writer(db,user);const v=issueUpdateInput.parse(input);const id=uuid.parse(issueId);
 if(!(await db.query('SELECT 1 FROM stock_vendor_issue WHERE id=$1 AND vendor_id=$2',[id,uuid.parse(vendorId)])).rows.length)throw new LabError('NOT_FOUND',404);
 if(v.action==='resolve')await db.query('SELECT stock_resolve_vendor_issue($1,$2,$3,$4)',[user.id,id,v.resolutionAction,v.note]);
 else await db.query('SELECT stock_cancel_vendor_issue($1,$2,$3,$4)',[user.id,id,v.reason,v.note]);
 await audit(db,user,v.action==='resolve'?'STOCK_VENDOR_ISSUE_RESOLVE':'STOCK_VENDOR_ISSUE_CANCEL','stock_vendor_issue',id);
 return {issueId:id};
}
