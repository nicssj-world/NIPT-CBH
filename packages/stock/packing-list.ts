import {excelSerialToIso} from '../historical/table';
import type {XlsxSheet} from '../readygen/xlsx';
import {SUPPLIER_BILL_MAX_ROWS,type SupplierBill,type SupplierBillRow} from './supplier-bill';

// Packing List (.xlsx) as a receiving source (Owner 2026-12-03). The model is the Bangkok Genomics packing list "PKL691202001/002":
// one worksheet per packing list, a title "PACKING LIST", "Date :" and "No. :" in the header block, then a table
// ITEM | CTN NO. | PRODUCT NAME | Ref. | LOT NO. | Exp. Date | SHIPPING CONDITION | QTY | UNIT that ends at the TOTAL row.
// The result is the SAME SupplierBill the Bill import produces, so matching, the per-LOT checklist, remembered codes and the
// draft -> confirm path are unchanged. Parsing only: nothing here creates a receipt or touches stock.
//
// Mapping to the Bill columns: Packing List No. -> Bill No., Date -> Bill Date, Ref. -> RDTH Code, PRODUCT NAME -> Material No.
// and Description. "-" (or empty) in Ref. means no code; "-" in Exp. Date means the product has no expiry date.
// A kit is shipped in numbered boxes of different temperature ("... Box 2"); each box is its own item coded <Ref>-B<n>, so the
// RDTH Code of such a row is <Ref>-B<n> (the Ref alone would point at every box of the kit).

const norm=(v:string)=>v.toUpperCase().replace(/[^A-Z0-9]/g,'');
const clean=(v:string|undefined)=>(v??'').replace(/\s+/g,' ').trim();
const fail=(message:string):{ok:false;message:string}=>({ok:false,message});
const BOX=/\bBOX\s*(\d{1,2})\s*$/i;

type Cell=string|undefined;
const textOf=(row:XlsxSheet['rows'][number]|undefined,column:number):Cell=>row?.cells.get(column)?.text;

function dateOf(text:string):string|null{
 const t=text.trim();
 if(/^\d{4}-\d{2}-\d{2}$/.test(t))return Number.isNaN(Date.parse(t+'T00:00:00Z'))?null:t;
 if(/^\d+(\.\d+)?$/.test(t))return excelSerialToIso(Math.floor(Number(t)));
 return null;
}

/** Value written to the right of a label such as "Date :" or "No. :" in the header block (above the table). */
function headerValue(sheet:XlsxSheet,beforeRow:number,label:RegExp):string|null{
 for(const row of sheet.rows){
  if(row.number>=beforeRow)break;
  const cells=[...row.cells.values()].sort((a,b)=>a.column-b.column);
  const at=cells.findIndex(c=>label.test(c.text.trim()));
  if(at>=0){const v=cells.slice(at+1).find(c=>c.text.trim());if(v)return v.text.trim();}
 }
 return null;
}

/** True when the sheet announces itself as a packing list (title in the first rows). */
const isPackingList=(sheet:XlsxSheet)=>sheet.rows.slice(0,4).some(r=>[...r.cells.values()].some(c=>norm(c.text)==='PACKINGLIST'));

/** null = the workbook is not a packing list (the caller falls back to the Bill format). */
export function parsePackingListSheets(sheets:readonly XlsxSheet[]):null|{ok:true;bill:SupplierBill}|{ok:false;message:string}{
 const lists=sheets.filter(isPackingList);
 if(!lists.length)return null;
 const rows:SupplierBillRow[]=[],numbers:string[]=[],dates=new Set<string>();
 for(const sheet of lists){
  const where=`Packing List "${sheet.name}"`;
  const headerRow=sheet.rows.find(r=>[...r.cells.values()].some(c=>norm(c.text)==='PRODUCTNAME'));
  if(!headerRow)return fail(`${where}: ไม่พบหัวตาราง PRODUCT NAME`);
  const col=new Map<string,number>();for(const c of headerRow.cells.values())col.set(norm(c.text),c.column);
  const need=[['PRODUCTNAME','PRODUCT NAME'],['REF','Ref.'],['LOTNO','LOT NO.'],['EXPDATE','Exp. Date'],['QTY','QTY']] as const;
  const missing=need.filter(([k])=>!col.has(k)).map(([,label])=>label);
  if(missing.length)return fail(`${where}: หัวตารางไม่มีคอลัมน์ ${missing.join(', ')}`);
  const number=headerValue(sheet,headerRow.number,/^no\.?\s*:?$/i);
  const date=dateOf(headerValue(sheet,headerRow.number,/^date\s*:?$/i)??'');
  if(!number||number.length>60)return fail(`${where}: ไม่พบเลขที่ Packing List (No.)`);
  if(!date)return fail(`${where}: ไม่พบวันที่ (Date) หรือรูปแบบวันที่ไม่ถูกต้อง`);
  numbers.push(number);dates.add(date);
  for(const row of sheet.rows){
   if(row.number<=headerRow.number)continue;
   const first=textOf(row,1)??'';
   if(norm(first)==='TOTAL')break;
   const product=clean(textOf(row,col.get('PRODUCTNAME')!)),lot=clean(textOf(row,col.get('LOTNO')!));
   if(!product&&!lot)continue;
   const at=`${where} แถว ${row.number}`;
   let ref=clean(textOf(row,col.get('REF')!));if(ref==='-')ref='';
   const lotOk=lot&&lot!=='-';
   const expText=clean(textOf(row,col.get('EXPDATE')!)),expiry=!expText||expText==='-'?'':dateOf(expText);
   const qtyText=clean(textOf(row,col.get('QTY')!)),quantity=Number(qtyText);
   if(!product||product.length>300)return fail(`${at}: ชื่อสินค้าไม่ถูกต้อง`);
   if(!lotOk||lot.length>100)return fail(`${at}: LOT ไม่ถูกต้อง`);
   if(expiry===null)return fail(`${at}: วันหมดอายุไม่ถูกต้อง`);
   if(!/^\d+$/.test(qtyText)||!Number.isSafeInteger(quantity)||quantity<1||quantity>1_000_000)return fail(`${at}: จำนวนต้องเป็นจำนวนเต็ม 1–1,000,000`);
   const box=BOX.exec(product)?.[1];
   rows.push({excelRow:row.number,billNumber:number,billDate:date,customerPo:'',rdthCode:ref&&box?`${ref}-B${Number(box)}`:ref,materialNo:product,description:product,lot,expiry,quantity});
  }
 }
 if(!rows.length)return fail('ไม่พบรายการสินค้าในไฟล์');
 if(rows.length>SUPPLIER_BILL_MAX_ROWS)return fail(`ไฟล์ต้องมีรายการไม่เกิน ${SUPPLIER_BILL_MAX_ROWS} แถว`);
 if(dates.size>1)return fail('ไฟล์มีมากกว่าหนึ่งวันที่ (Date) กรุณาแยกไฟล์');
 return {ok:true,bill:{invoiceNumber:[...new Set(numbers)].join(' / ').slice(0,120),invoiceDate:[...dates][0],poNumber:'',rows}};
}
