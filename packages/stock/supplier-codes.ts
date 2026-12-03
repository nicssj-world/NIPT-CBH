import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {LabError,assertSession,audit,need,uuid,type Staff} from '../lab/core';
import {readXlsx,XlsxError} from '../readygen/xlsx';
import {writeArchive,xmlEscape} from '../workbook/archive';
import {excelSerialToIso} from '../historical/table';
import {parsePackingListSheets} from './packing-list';
import {SUPPLIER_BILL_HEADERS,SUPPLIER_BILL_MAX_BYTES,SUPPLIER_BILL_MAX_ROWS,groupSupplierBillLots,normalizeSupplierCode,parseSupplierBillTable,
 type SupplierBillImport,type SupplierCodeAlias} from './supplier-bill';

// Supplier Bill import and remembered supplier codes (Owner 2026-12-01, stock round S4): port of Stock-BM
// lib/server/supplier-bill-xlsx.ts and lib/server/supplier-codes.ts. BM read and wrote the workbook with exceljs; NIPT already has
// a bounded read-only xlsx reader and an OPC writer, so no new dependency. In BM, Admin mappings were approved at once and Staff
// mappings waited for Admin approval; in NIPT LAB_STAFF does everything (Owner 2026-12-01), so a mapping is approved at once.

type Row=Record<string,unknown>;
const s=(v:unknown)=>typeof v==='string'?v:v instanceof Date?v.toISOString():v==null?'':String(v);
const ns=(v:unknown)=>v==null?null:s(v);
/** A refusal whose message is BM's own text (row numbers, codes); the route shows `details.message`. */
const billError=(message:string,status=400)=>new LabError('STOCK_BILL_INVALID',status,{message});

async function writer(db:Queryable,user:Staff){await assertSession(db,user);need(user,'stock.write');}
async function log(db:Queryable,user:Staff,action:string,entityId:string,detail:Record<string,unknown>){
 await db.query('INSERT INTO stock_audit_log(actor_id,action,entity_type,entity_id,detail) VALUES($1,$2,$3,$4,$5)',[user.id,action,'supplier-item-code',entityId,JSON.stringify(detail)]);
 await audit(db,user,'STOCK_'+action.replace(/^receiving\./,'').replace(/[.-]/g,'_').toUpperCase(),'supplier_item_code',entityId);
}

// ── Workbook ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** Reads worksheet "Bill" (or the first sheet) into a 9-column table, like CHEM-IMMUNO-QMS. Date columns stored as Excel dates
 *  (serial numbers) become YYYY-MM-DD, as exceljs gave BM a Date; every other cell is its stored text. */
export function readSupplierBillTable(bytes:Buffer):unknown[][]{
 let sheets;
 try{sheets=readXlsx(bytes,{maxRows:SUPPLIER_BILL_MAX_ROWS+1});}
 catch(e){
  if(e instanceof XlsxError&&e.message==='XLSX_TOO_MANY_ROWS')throw billError(`ไฟล์ต้องมี Worksheet Bill และรายการไม่เกิน ${SUPPLIER_BILL_MAX_ROWS} แถว`);
  throw billError('อ่านไฟล์ Excel ไม่สำเร็จ กรุณาใช้รูปแบบเดียวกับไฟล์ Bill ตัวอย่าง');
 }
 const sheet=sheets.find(x=>x.name==='Bill')??sheets[0];
 const last=sheet?.rows.at(-1)?.number??0;
 if(!sheet||last>SUPPLIER_BILL_MAX_ROWS+1)throw billError(`ไฟล์ต้องมี Worksheet Bill และรายการไม่เกิน ${SUPPLIER_BILL_MAX_ROWS} แถว`);
 const byNumber=new Map(sheet.rows.map(r=>[r.number,r]));
 const table:unknown[][]=[];
 for(let n=1;n<=last;n++){
  const row=byNumber.get(n);
  table.push(Array.from({length:9},(_,index)=>{
   const text=row?.cells.get(index+1)?.text??'';
   if((index===1||index===7)&&/^\d+(\.\d+)?$/.test(text))return excelSerialToIso(Math.floor(Number(text)))??text;
   return text;
  }));
 }
 return table;
}

/** null when the workbook is not a Packing List (or cannot be read: the Bill reader then reports it in its own words). */
function readPackingList(bytes:Buffer){
 let sheets;try{sheets=readXlsx(bytes,{maxRows:SUPPLIER_BILL_MAX_ROWS+1});}catch{return null;}
 return parsePackingListSheets(sheets);
}

const excelDate=(iso:string)=>(Date.parse(iso+'T00:00:00Z')-Date.UTC(1899,11,30))/86400000;
/** Blank template in the import format, with one example row and a notes sheet (BM buildSupplierBillTemplate). Date columns are
 *  real Excel dates and code columns are text so leading zeros survive. */
export function buildSupplierBillTemplate():Buffer{
 const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
 const col=(n:number)=>String.fromCharCode(65+n);
 const str=(ref:string,v:string,style=1)=>`<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(v)}</t></is></c>`;
 const num=(ref:string,v:number,style:number)=>`<c r="${ref}" s="${style}"><v>${v}</v></c>`;
 const widths=[14,12,16,16,16,42,14,12,8],colStyle=(i:number)=>i===1||i===7?2:i===8?3:1;
 const header=`<row r="1">${SUPPLIER_BILL_HEADERS.map((h,i)=>str(`${col(i)}1`,h,4)).join('')}</row>`;
 const example=['5346807724','2026-10-07','consignment','08056692190','101002426','ตัวอย่างน้ำยา — ลบแถวนี้ก่อนใช้งาน','A001','2027-08-31','10'];
 const exampleRow=`<row r="2">${example.map((v,i)=>i===1||i===7?num(`${col(i)}2`,excelDate(v),2):i===8?num(`${col(i)}2`,Number(v),3):str(`${col(i)}2`,v)).join('')}</row>`;
 const bill=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`+
  `<cols>${widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" style="${colStyle(i)}" customWidth="1"/>`).join('')}</cols><sheetData>${header}${exampleRow}</sheetData></worksheet>`;
 const notesRows:[string,string][]=[
  ['คอลัมน์','รายละเอียด'],
  ['Bill No.','เลขที่ Bill/Invoice ของผู้ขาย — ทั้งไฟล์ต้องเป็น Bill เดียวกัน (ใช้เป็นเลขที่ใบรับเข้า)'],
  ['Bill Date','วันที่ Bill — เซลล์วันที่ของ Excel หรือข้อความ YYYY-MM-DD'],
  ['Customer PO','เลข PO (ทั้งไฟล์ต้องเป็นเลขเดียวกัน) หรือ consignment / เว้นว่าง'],
  ['RDTH Code','REF ของผู้ขาย — ใช้จับคู่กับ Catalog/REF ใน Item Master (เก็บเป็นข้อความเพื่อไม่ให้เลข 0 หน้าหาย)'],
  ['Material No.','รหัส Material ของผู้ขาย — ใช้จับคู่สำรองเมื่อ RDTH Code ไม่พบ'],
  ['Description','ชื่อสินค้าตาม Bill'],
  ['Lot','เลข LOT (ไม่เกิน 100 ตัวอักษร) — LOT เดียวกันหลายแถวจะรวมจำนวนให้'],
  ['Exp. Date','วันหมดอายุ — เซลล์วันที่ของ Excel หรือข้อความ YYYY-MM-DD'],
  ['Qty','จำนวนเต็ม 1–1,000,000'],
  ['ข้อจำกัด',`Worksheet ชื่อ Bill · ไม่เกิน ${SUPPLIER_BILL_MAX_ROWS} แถว · ไฟล์ .xlsx ไม่เกิน 2 MB · รูปแบบเดียวกับ CHEM-IMMUNO-QMS`]];
 const notes=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${ns}"><cols><col min="1" max="1" width="18" customWidth="1"/><col min="2" max="2" width="90" customWidth="1"/></cols><sheetData>`+
  notesRows.map((r,i)=>`<row r="${i+1}">${str(`A${i+1}`,r[0],i?0:5)}${str(`B${i+1}`,r[1],i?0:5)}</row>`).join('')+'</sheetData></worksheet>';
 const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${ns}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>`+
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'+
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE4EFF0"/><bgColor indexed="64"/></patternFill></fill></fills>'+
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
  '<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'+
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'+
  '<xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'+
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
 const sheetType='application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
 return writeArchive(new Map(Object.entries({
  '[Content_Types].xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${sheetType}"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="${sheetType}"/></Types>`,
  '_rels/.rels':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  'xl/workbook.xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Bill" sheetId="1" r:id="rId1"/><sheet name="วิธีกรอก" sheetId="2" r:id="rId2"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
  'xl/styles.xml':styles,
  'xl/worksheets/sheet1.xml':bill,
  'xl/worksheets/sheet2.xml':notes,
 }).map(([k,v])=>[k,Buffer.from(v)])));
}

// ── Import (read-only) ─────────────────────────────────────────────────────────────────────────────────────────────
/** Parses a supplier Bill (.xlsx) and matches each LOT to the items. Read-only: it creates no receipt and writes no stock. The page
 *  turns the result into a per-LOT checklist that still goes through the normal draft -> confirm path (BM route
 *  app/api/receiving/import/supplier-bill). */
export async function importSupplierBill(db:Queryable,user:Staff,input:{vendorId:string;fileName:string;bytes:Buffer}):Promise<SupplierBillImport>{
 await writer(db,user);
 if(!uuid.safeParse(input.vendorId).success)throw billError('กรุณาเลือก Vendor ก่อน Import');
 if(!input.fileName.toLowerCase().endsWith('.xlsx')||input.bytes.length===0||input.bytes.length>SUPPLIER_BILL_MAX_BYTES)throw billError('กรุณาเลือกไฟล์ Excel (.xlsx) ขนาดไม่เกิน 2 MB');
 // A Packing List (Owner 2026-12-03) becomes the same bill; any other workbook is read as the Bill format.
 const parsed=readPackingList(input.bytes)??parseSupplierBillTable(readSupplierBillTable(input.bytes));
 if(!parsed.ok)throw billError(parsed.message);
 if(!(await db.query('SELECT 1 FROM stock_vendor WHERE id=$1 AND is_active',[input.vendorId])).rows.length)throw billError('ไม่พบ Vendor ที่ใช้งานอยู่',404);
 const items=(await db.query<Row>('SELECT id,item_code,catalog_no FROM stock_item WHERE is_active')).rows.map(r=>({id:s(r.id),itemCode:s(r.item_code),catalogNo:ns(r.catalog_no)}));
 const grouped=groupSupplierBillLots(parsed.bill.rows,items,await approvedSupplierCodeAliases(db,input.vendorId));
 if(!grouped.ok)throw billError(grouped.message);
 return {fileName:input.fileName.slice(0,200),invoiceNumber:parsed.bill.invoiceNumber,invoiceDate:parsed.bill.invoiceDate,poNumber:parsed.bill.poNumber,rowCount:parsed.bill.rows.length,lots:grouped.lots};
}

// ── Remembered supplier codes ──────────────────────────────────────────────────────────────────────────────────────
export type SupplierCodeStatus='pending'|'approved'|'rejected'|'revoked';
export type SupplierItemCode={id:string;vendorId:string;codeKind:'rdth'|'material';codeRaw:string;codeNormalized:string;stockItemId:string;descriptionText:string|null;status:SupplierCodeStatus;
 requestedBy:string;requestedByName:string|null;requestedAt:string;reviewedBy:string|null;reviewedByName:string|null;reviewedAt:string|null;reviewNote:string|null};

/** Pending + approved mappings, newest first, with requester / reviewer names. */
export async function listSupplierCodes(db:Queryable):Promise<SupplierItemCode[]>{
 const rows=(await db.query<Row>(`SELECT c.*,ru.display_name requested_by_name,vu.display_name reviewed_by_name FROM stock_supplier_item_code c
  JOIN app_user ru ON ru.id=c.requested_by LEFT JOIN app_user vu ON vu.id=c.reviewed_by WHERE c.status IN ('pending','approved') ORDER BY c.requested_at DESC LIMIT 2000`)).rows;
 return rows.map(r=>({id:s(r.id),vendorId:s(r.vendor_id),codeKind:s(r.code_kind)==='material'?'material':'rdth',codeRaw:s(r.code_raw),codeNormalized:s(r.code_normalized),stockItemId:s(r.stock_item_id),
  descriptionText:ns(r.description_text),status:s(r.status) as SupplierCodeStatus,requestedBy:s(r.requested_by),requestedByName:ns(r.requested_by_name),requestedAt:s(r.requested_at),
  reviewedBy:ns(r.reviewed_by),reviewedByName:ns(r.reviewed_by_name),reviewedAt:ns(r.reviewed_at),reviewNote:ns(r.review_note)}));
}
/** Only approved mappings take part in matching. */
export async function approvedSupplierCodeAliases(db:Queryable,vendorId:string):Promise<SupplierCodeAlias[]>{
 return (await db.query<Row>("SELECT code_kind,code_normalized,stock_item_id FROM stock_supplier_item_code WHERE vendor_id=$1 AND status='approved'",[vendorId])).rows
  .map(r=>({codeKind:s(r.code_kind)==='material'?'material':'rdth',codeNormalized:s(r.code_normalized),stockItemId:s(r.stock_item_id)}));
}

const supplierCode=z.string().trim().min(1).max(120);
export const supplierCodeCreateInput=z.strictObject({vendorId:uuid,stockItemId:uuid,rdthCode:supplierCode.nullish(),materialNo:supplierCode.nullish(),description:z.string().max(500).nullish()})
 .refine(v=>Boolean(v.rdthCode||v.materialNo),{message:'SUPPLIER_CODE_REQUIRED'});
export const supplierCodeReviewInput=z.strictObject({action:z.enum(['approve','reject','revoke']),note:z.string().max(1000).nullish()});

/** Remembers RDTH Code / Material No. -> item for one vendor. A code already bound to a different item (by mapping or by an item's
 *  REF / item code) is refused. LAB_STAFF mappings are approved at once (BM Admin path; Owner 2026-12-01). */
export async function requestSupplierCodes(db:Queryable,user:Staff,input:unknown):Promise<{status:'approved'|'pending'}>{
 await writer(db,user);const v=supplierCodeCreateInput.parse(input);
 if(!(await db.query('SELECT 1 FROM stock_vendor WHERE id=$1 AND is_active',[v.vendorId])).rows.length)throw billError('ไม่พบ Vendor ที่ใช้งานอยู่',404);
 if(!(await db.query('SELECT 1 FROM stock_item WHERE id=$1 AND is_active',[v.stockItemId])).rows.length)throw billError('ไม่พบสินค้าที่ใช้งานอยู่ใน Item Master',404);
 const codes=([['rdth',v.rdthCode],['material',v.materialNo]] as const).map(([kind,raw])=>({kind,raw:(raw??'').trim(),normalized:normalizeSupplierCode(raw)})).filter(c=>c.raw);
 if(codes.some(c=>!c.normalized||c.normalized.length>120))throw billError('รหัสผู้ขายไม่ถูกต้อง');
 // A code that is already some other item's REF / item code would make matching ambiguous.
 const master=(await db.query<Row>('SELECT id,item_code,catalog_no FROM stock_item WHERE is_active')).rows;
 for(const c of codes){
  const clash=master.find(r=>s(r.id)!==v.stockItemId&&(normalizeSupplierCode(ns(r.catalog_no))===c.normalized||normalizeSupplierCode(s(r.item_code))===c.normalized));
  if(clash)throw billError(`รหัส ${c.raw} ตรงกับ REF/รหัสของสินค้าอื่นใน Item Master (${s(clash.item_code)}) — กรุณาแก้ทะเบียนสินค้าแทนการจับคู่`,409);
 }
 const live=(await db.query<Row>("SELECT id,code_kind,code_normalized,stock_item_id,status FROM stock_supplier_item_code WHERE vendor_id=$1 AND status IN ('pending','approved') AND code_normalized=ANY($2::text[]) FOR UPDATE",
  [v.vendorId,codes.map(c=>c.normalized)])).rows;
 for(const c of codes){
  const existing=live.find(r=>s(r.code_kind)===c.kind&&s(r.code_normalized)===c.normalized);
  if(existing&&s(existing.stock_item_id)!==v.stockItemId)throw billError(`รหัส ${c.raw} ผูกกับสินค้าอื่นไว้แล้ว${s(existing.status)==='pending'?' (รออนุมัติ)':''} — ให้ Admin ยกเลิกการจับคู่เดิมก่อน`,409);
  if(existing&&s(existing.status)==='approved')continue;
  if(existing){
   await db.query("UPDATE stock_supplier_item_code SET status='approved',reviewed_by=$2,reviewed_at=now(),updated_at=now() WHERE id=$1 AND status='pending'",[s(existing.id),user.id]);
   await log(db,user,'receiving.supplierCode.approve',s(existing.id),{vendorId:v.vendorId,code:c.normalized,kind:c.kind});continue;
  }
  await db.query('SAVEPOINT stock_supplier_code');
  let id:string;
  try{id=(await db.query<{id:string}>(`INSERT INTO stock_supplier_item_code(vendor_id,code_kind,code_raw,code_normalized,stock_item_id,description_text,status,requested_by,reviewed_by,reviewed_at)
    VALUES($1,$2,$3,$4,$5,$6,'approved',$7,$7,now()) RETURNING id`,[v.vendorId,c.kind,c.raw,c.normalized,v.stockItemId,v.description?.trim()||null,user.id])).rows[0].id;
   await db.query('RELEASE SAVEPOINT stock_supplier_code');}
  catch(e){await db.query('ROLLBACK TO SAVEPOINT stock_supplier_code');if((e as {code?:string}).code==='23505')throw billError(`รหัส ${c.raw} ถูกจับคู่ไปแล้วโดยผู้ใช้อื่น — โหลดหน้าใหม่แล้วตรวจอีกครั้ง`,409);throw e;}
  await log(db,user,'receiving.supplierCode.create',id,{vendorId:v.vendorId,stockItemId:v.stockItemId,code:c.normalized,kind:c.kind});
 }
 return {status:'approved'};
}

/** Approve / reject a pending mapping, or revoke an approved one (BM: Admin; NIPT: LAB_STAFF). */
export async function reviewSupplierCode(db:Queryable,user:Staff,id:string,input:unknown){
 await writer(db,user);const v=supplierCodeReviewInput.parse(input);uuid.parse(id);
 const expected=v.action==='revoke'?'approved':'pending';
 const status=v.action==='approve'?'approved':v.action==='reject'?'rejected':'revoked';
 const row=(await db.query<Row>('UPDATE stock_supplier_item_code SET status=$3,reviewed_by=$4,reviewed_at=now(),review_note=$5,updated_at=now() WHERE id=$1 AND status=$2 RETURNING id,vendor_id,code_normalized,code_kind',
  [id,expected,status,user.id,v.note?.trim()||null])).rows[0];
 if(!row)throw billError(v.action==='revoke'?'การจับคู่นี้ไม่ได้อยู่ในสถานะอนุมัติแล้ว':'รายการนี้ไม่ได้รออนุมัติแล้ว — โหลดหน้าใหม่',409);
 await log(db,user,`receiving.supplierCode.${v.action}`,id,{vendorId:s(row.vendor_id),code:s(row.code_normalized),kind:s(row.code_kind),note:v.note??null});
}
