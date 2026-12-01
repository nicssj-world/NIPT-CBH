import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {testDatabase} from '../helpers/database';
import {tx,labUsers} from '../helpers/lab';
import * as stock from '../../packages/stock/service';
import * as rcv from '../../packages/stock/receiving';
import * as scan from '../../packages/stock/scan';
import {addCalendarMonths} from '../../packages/stock/vendor-vocab';
import type {Queryable} from '../../packages/db/connection';
import type {Staff} from '../../packages/lab/core';

// สแกนบาร์โค้ดผู้ผลิต (Owner 2026-12-01, round S3): barcodes learned at receiving, scan -> lot / item, quick issue, batch issue.
let db:PGlite,u:Awaited<ReturnType<typeof labUsers>>,today='';
const q=()=>db as unknown as Queryable;
const run=<T>(fn:(t:Queryable)=>Promise<T>)=>tx(q(),fn);
const staff=()=>u.staff as Staff;
const code=async(p:Promise<unknown>)=>p.then(()=>'OK',(e:{name?:string;code?:string;message?:string})=>e.name==='ZodError'?'VALIDATION':e.code&&/^[A-Z][A-Z_]+$/.test(e.code)?e.code:(e.message??'').match(/[A-Z][A-Z0-9_]{3,}/)?.[0]??e.message);
// GS1 DataMatrix in the parenthesised form, as BM's fixtures (GTIN 09501101530013).
const GTIN='09501101530013',gs1=(lot:string,exp='271231')=>`(01)${GTIN}(17)${exp}(10)${lot}`;
beforeAll(async()=>{db=await testDatabase();u=await labUsers(db);today=(await db.query<{d:string}>("SELECT ((now() AT TIME ZONE 'Asia/Bangkok')::date)::text d")).rows[0].d;},120_000);
afterAll(async()=>{await db.close();});

describe('manufacturer barcode scanning',()=>{
 it('learns barcodes at receiving, resolves lots and items, quick-issues and batch-issues',async()=>{
  const cat=await run(t=>stock.createCategory(t,staff(),{name:'SYN scan'}));
  const a=await run(t=>stock.createLocation(t,staff(),{code:'SC-A',name:'ตู้ A'}));
  const b=await run(t=>stock.createLocation(t,staff(),{code:'SC-B',name:'ตู้ B'}));
  const vendor=await run(t=>stock.createVendor(t,staff(),{name:'SYNTHETIC scan vendor'}));
  const kit=await run(t=>stock.createItem(t,staff(),{itemCode:'SC-KIT',name:'SYNTHETIC scan kit',categoryId:cat.id,unit:'kit',minimumStock:0,expiryWarningDays:30,defaultIssueQty:2,trackLot:true,trackExpiry:true}));
  const tips=await run(t=>stock.createItem(t,staff(),{itemCode:'SC-TIP',name:'SYNTHETIC tips',categoryId:cat.id,unit:'box',minimumStock:0,expiryWarningDays:30,trackLot:true,trackExpiry:false}));
  const glov=await run(t=>stock.createItem(t,staff(),{itemCode:'SC-GLV',name:'SYNTHETIC gloves',categoryId:cat.id,unit:'box',minimumStock:0,expiryWarningDays:30,trackLot:true,trackExpiry:false}));
  const exp=addCalendarMonths(today,18);

  // Unknown before anything is known; receiving with the scanned GS1 code teaches the GTIN and the lot
  expect((await run(t=>scan.resolveScan(t,staff(),{code:gs1('LOTA')}))).kind).toBe('unknown');
  const r=await run(t=>rcv.createReceiptDraft(t,staff(),{vendorId:vendor.id,lines:[
   {stockItemId:kit.id,lotNumber:'LOTA',expiryDate:exp,locationId:a.id,receivedQty:6,barcode:{raw:gs1('LOTA'),symbology:']d2',standard:'gs1',gtin:GTIN,lot:'LOTA',expiry:'2027-12-31'}},
   {stockItemId:tips.id,lotNumber:'T1',locationId:b.id,receivedQty:3,barcode:{raw:'PLAIN-1'}},
   {stockItemId:glov.id,lotNumber:'G1',locationId:b.id,receivedQty:3,barcode:{raw:'PLAIN-1'}}]}));
  await run(t=>rcv.confirmReceipt(t,staff(),r.receiptId));
  expect((await db.query("SELECT barcode FROM stock_item_barcode WHERE item_id=$1",[kit.id])).rows).toEqual([{barcode:GTIN}]);
  expect((await db.query("SELECT count(*)::int n FROM stock_lot_barcode WHERE barcode='PLAIN-1'")).rows[0]).toEqual({n:2});

  // GS1 with a known lot -> that lot (another box of the same lot has a different serial/raw string but resolves the same)
  const lotHit=await run(t=>scan.resolveScan(t,u.auditor as Staff,{code:gs1('LOTA')+'(21)SER9',symbologyId:']d2'}));
  expect(lotHit).toMatchObject({kind:'lot',itemCode:'SC-KIT',defaultIssueQty:2,lot:{lotNumber:'LOTA',totalOnHand:6,suggestedLocationId:a.id}});
  expect(lotHit.parsed).toMatchObject({standard:'gs1',gtin:GTIN,lot:'LOTA',expiry:'2027-12-31'});
  // GS1 of a lot not yet received -> the item, with its stocked lots
  expect(await run(t=>scan.resolveScan(t,staff(),{code:gs1('NEWLOT')}))).toMatchObject({kind:'item',itemCode:'SC-KIT',lots:[{lotNumber:'LOTA'}]});
  // The same plain code on two items -> ambiguous
  const amb=await run(t=>scan.resolveScan(t,staff(),{code:'PLAIN-1'}));
  expect(amb.kind).toBe('ambiguous');expect(amb.candidates!.map(c=>c.itemCode).sort()).toEqual(['SC-GLV','SC-TIP']);

  // Linking: a GS1 package code is stored by its GTIN; a barcode belongs to one item only
  expect(await code(run(t=>scan.linkItemBarcode(t,staff(),{itemId:tips.id,barcode:gs1('X')})))).toBe('STOCK_BARCODE_TAKEN');
  const link=await run(t=>scan.linkItemBarcode(t,staff(),{itemId:tips.id,barcode:'TIP-BOX-1'}));
  expect(await run(t=>scan.resolveScan(t,staff(),{code:'TIP-BOX-1'}))).toMatchObject({kind:'item',itemCode:'SC-TIP'});
  expect((await run(t=>stock.stockWorkspace(t,staff()))).items.find(i=>i.id===tips.id)!.barcodes.map(x=>x.barcode)).toEqual(['TIP-BOX-1']);
  await run(t=>scan.unlinkItemBarcode(t,staff(),link.barcodeId));
  expect((await run(t=>scan.resolveScan(t,staff(),{code:'TIP-BOX-1'}))).kind).toBe('unknown');

  // Quick issue: default quantity 2 from the location holding the lot; the auditor cannot
  const quick=await run(t=>scan.quickIssue(t,staff(),{lotId:lotHit.lot!.id}));
  expect(quick).toMatchObject({itemCode:'SC-KIT',lotNumber:'LOTA',locationCode:'SC-A',quantity:2,unit:'kit'});
  expect(await code(run(t=>scan.quickIssue(t,u.auditor as Staff,{lotId:lotHit.lot!.id})))).toBe('FORBIDDEN');
  const ws=await run(t=>stock.stockWorkspace(t,staff()));
  expect(ws.items.find(i=>i.id===kit.id)!.totalOnHand).toBe(4);
  expect(ws.transactions.find(t=>t.id===quick.transactionId)).toMatchObject({purpose:'Barcode scan issue',reference:'auto-scan'});

  // Batch issue: lines are independent — the one asking too much fails, the others are saved
  const tipLot=ws.items.find(i=>i.id===tips.id)!.lots[0].id,gloveLot=ws.items.find(i=>i.id===glov.id)!.lots[0].id;
  const batch=await run(t=>scan.issueBatch(t,staff(),{purpose:'NIPT run',lines:[{lotId:tipLot,locationId:b.id,quantity:1},{lotId:gloveLot,locationId:b.id,quantity:99},{lotId:lotHit.lot!.id,locationId:a.id,quantity:1}]}));
  expect(batch.results.map(x=>[x.ok,x.error??null])).toEqual([[true,null],[false,'STOCK_INSUFFICIENT'],[true,null]]);
  const after=(await run(t=>stock.stockWorkspace(t,staff()))).items;
  expect([after.find(i=>i.id===tips.id)!.totalOnHand,after.find(i=>i.id===glov.id)!.totalOnHand,after.find(i=>i.id===kit.id)!.totalOnHand]).toEqual([2,3,3]);
 });
});
