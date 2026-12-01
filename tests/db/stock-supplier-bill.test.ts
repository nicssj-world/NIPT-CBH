import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {testDatabase} from '../helpers/database';
import {tx,labUsers} from '../helpers/lab';
import * as stock from '../../packages/stock/service';
import * as rcv from '../../packages/stock/receiving';
import * as codes from '../../packages/stock/supplier-codes';
import {addCalendarMonths} from '../../packages/stock/vendor-vocab';
import type {Queryable} from '../../packages/db/connection';
import type {Staff} from '../../packages/lab/core';

// Supplier Bill import (Owner 2026-12-01, round S4): read-only import + matching, remembered supplier codes per vendor,
// receipts recorded with source 'import' and the Bill quantity as the expected quantity.
let db:PGlite,u:Awaited<ReturnType<typeof labUsers>>,today='';
const q=()=>db as unknown as Queryable;
const run=<T>(fn:(t:Queryable)=>Promise<T>)=>tx(q(),fn);
const staff=()=>u.staff as Staff;
const fail=async(p:Promise<unknown>)=>p.then(()=>'OK',(e:{name?:string;code?:string;details?:{message?:string}})=>e.name==='ZodError'?'VALIDATION':e.details?.message??e.code??'ERR');
beforeAll(async()=>{db=await testDatabase();u=await labUsers(db);today=(await db.query<{d:string}>("SELECT ((now() AT TIME ZONE 'Asia/Bangkok')::date)::text d")).rows[0].d;},120_000);
afterAll(async()=>{await db.close();});

describe('supplier Bill import',()=>{
 it('matches LOTs from the workbook, remembers codes per vendor, and receives with source import',async()=>{
  const cat=await run(t=>stock.createCategory(t,staff(),{name:'SYN bill'}));
  const loc=await run(t=>stock.createLocation(t,staff(),{code:'BL-A',name:'ตู้ Bill'}));
  const vendor=await run(t=>stock.createVendor(t,staff(),{name:'SYNTHETIC bill vendor'}));
  const other=await run(t=>stock.createVendor(t,staff(),{name:'SYNTHETIC other vendor'}));
  const kit=await run(t=>stock.createItem(t,staff(),{itemCode:'BL-KIT',name:'SYNTHETIC bill kit',categoryId:cat.id,unit:'kit',minimumStock:0,expiryWarningDays:30,trackLot:true,trackExpiry:true,catalogNo:'8056692190'}));
  const tips=await run(t=>stock.createItem(t,staff(),{itemCode:'BL-TIP',name:'SYNTHETIC bill tips',categoryId:cat.id,unit:'box',minimumStock:0,expiryWarningDays:30,trackLot:true,trackExpiry:true}));
  const template=codes.buildSupplierBillTemplate();

  // Template row: RDTH 08056692190 matches the kit's REF 8056692190 (leading zero lost); nothing is written
  const before=(await db.query<{n:number}>('SELECT count(*)::int n FROM stock_receipt')).rows[0].n;
  const imp=await run(t=>codes.importSupplierBill(t,staff(),{vendorId:vendor.id,fileName:'bill.xlsx',bytes:template}));
  expect(imp).toMatchObject({invoiceNumber:'5346807724',invoiceDate:'2026-10-07',poNumber:'',rowCount:1,lots:[{lot:'A001',quantity:10,expiry:'2027-08-31',match:{status:'matched',itemId:kit.id,via:'rdth'}}]});
  expect((await db.query<{n:number}>('SELECT count(*)::int n FROM stock_receipt')).rows[0].n).toBe(before);
  expect(await fail(run(t=>codes.importSupplierBill(t,staff(),{vendorId:vendor.id,fileName:'bill.csv',bytes:template})))).toBe('กรุณาเลือกไฟล์ Excel (.xlsx) ขนาดไม่เกิน 2 MB');
  expect(await fail(run(t=>codes.importSupplierBill(t,u.auditor as Staff,{vendorId:vendor.id,fileName:'bill.xlsx',bytes:template})))).toBe('FORBIDDEN');

  // Remember Material No. 101002426 -> tips for this vendor only; approved at once (LAB_STAFF = BM Admin)
  expect(await run(t=>codes.requestSupplierCodes(t,staff(),{vendorId:vendor.id,stockItemId:tips.id,materialNo:'101002426',description:'Test'}))).toEqual({status:'approved'});
  expect(await run(t=>codes.approvedSupplierCodeAliases(t,vendor.id))).toEqual([{codeKind:'material',codeNormalized:'101002426',stockItemId:tips.id}]);
  expect(await run(t=>codes.approvedSupplierCodeAliases(t,other.id))).toEqual([]);
  // RDTH -> kit and Material -> tips now disagree: a conflict, never guessed
  expect((await run(t=>codes.importSupplierBill(t,staff(),{vendorId:vendor.id,fileName:'bill.xlsx',bytes:template}))).lots[0].match.status).toBe('conflict');
  // Same code to another item is refused; a code that is another item's REF is refused; repeating the same mapping is fine
  expect(await fail(run(t=>codes.requestSupplierCodes(t,staff(),{vendorId:vendor.id,stockItemId:kit.id,materialNo:'101-002-426'})))).toContain('ผูกกับสินค้าอื่นไว้แล้ว');
  expect(await fail(run(t=>codes.requestSupplierCodes(t,staff(),{vendorId:vendor.id,stockItemId:tips.id,rdthCode:'8056692190'})))).toContain('ตรงกับ REF/รหัสของสินค้าอื่น');
  expect(await run(t=>codes.requestSupplierCodes(t,staff(),{vendorId:vendor.id,stockItemId:tips.id,materialNo:'101002426'}))).toEqual({status:'approved'});
  expect(await fail(run(t=>codes.requestSupplierCodes(t,staff(),{vendorId:vendor.id,stockItemId:tips.id})))).toBe('VALIDATION');
  const list=await run(t=>codes.listSupplierCodes(t));
  expect(list).toHaveLength(1);expect(list[0]).toMatchObject({codeRaw:'101002426',status:'approved',requestedByName:expect.any(String),reviewedByName:expect.any(String)});
  // Revoke, then it no longer takes part; revoking twice is refused; the audit trail has both
  await run(t=>codes.reviewSupplierCode(t,staff(),list[0].id,{action:'revoke',note:'ผิดรายการ'}));
  expect(await run(t=>codes.approvedSupplierCodeAliases(t,vendor.id))).toEqual([]);
  expect(await fail(run(t=>codes.reviewSupplierCode(t,staff(),list[0].id,{action:'revoke'})))).toBe('การจับคู่นี้ไม่ได้อยู่ในสถานะอนุมัติแล้ว');
  expect((await db.query("SELECT action FROM stock_audit_log WHERE entity_type='supplier-item-code' ORDER BY created_at")).rows.map(r=>(r as {action:string}).action))
   .toEqual(['receiving.supplierCode.create','receiving.supplierCode.revoke']);
  // A pending mapping (as BM Staff would leave one) is approved when requested again, or can be rejected
  await db.query("INSERT INTO stock_supplier_item_code(vendor_id,code_kind,code_raw,code_normalized,stock_item_id,requested_by) VALUES($1,'rdth','X-1','X1',$2,$3)",[vendor.id,tips.id,u.staff.id]);
  await run(t=>codes.requestSupplierCodes(t,staff(),{vendorId:vendor.id,stockItemId:tips.id,rdthCode:'X-1'}));
  expect((await db.query("SELECT status FROM stock_supplier_item_code WHERE code_normalized='X1'")).rows).toEqual([{status:'approved'}]);

  // Receive the Bill LOT: source import, Bill quantity kept as the expected quantity, note names the Bill
  const exp=addCalendarMonths(today,18);
  const r=await run(t=>rcv.createReceiptDraft(t,staff(),{vendorId:vendor.id,receiptNo:'5346807724',source:'import',note:'นำเข้าจาก Excel Bill 5346807724',
   lines:[{stockItemId:kit.id,lotNumber:'A001',expiryDate:exp,locationId:loc.id,receivedQty:9,expectedQty:10}]}));
  await run(t=>rcv.confirmReceipt(t,staff(),r.receiptId));
  expect((await db.query('SELECT source,receipt_no FROM stock_receipt WHERE id=$1',[r.receiptId])).rows).toEqual([{source:'import',receipt_no:'5346807724'}]);
  expect((await db.query('SELECT expected_qty::float8 e,received_qty::float8 r FROM stock_receipt_line WHERE receipt_id=$1',[r.receiptId])).rows).toEqual([{e:10,r:9}]);
  const ws=await run(t=>rcv.receivingWorkspace(t,staff()));
  expect(ws.receipts.find(x=>x.id===r.receiptId)?.source).toBe('import');
  expect(ws.supplierCodes.map(c=>c.codeNormalized)).toEqual(['X1']);
  // Ordinary receipts stay manual; source is limited to BM's values
  const m=await run(t=>rcv.createReceiptDraft(t,staff(),{vendorId:vendor.id,lines:[{stockItemId:tips.id,lotNumber:'T9',expiryDate:exp,locationId:loc.id,receivedQty:1}]}));
  expect((await db.query('SELECT source FROM stock_receipt WHERE id=$1',[m.receiptId])).rows).toEqual([{source:'manual'}]);
  expect(await fail(run(t=>rcv.createReceiptDraft(t,staff(),{vendorId:vendor.id,source:'ocr',lines:[{stockItemId:tips.id,lotNumber:'T9',expiryDate:exp,locationId:loc.id,receivedQty:1}]})))).toBe('VALIDATION');
 });
});
