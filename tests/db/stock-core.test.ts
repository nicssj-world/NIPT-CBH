import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {testDatabase,addUser} from '../helpers/database';
import {tx,labUsers} from '../helpers/lab';
import * as svc from '../../packages/stock/service';
import type {Queryable} from '../../packages/db/connection';
import type {Staff} from '../../packages/lab/core';
import {todayBangkok} from '../../packages/stock/rules';

// ระบบ Stock น้ำยา (Owner 2026-12-01): the Stock-BM ledger rules, ported to NIPT, run against the real migrations.
let db:PGlite,u:Awaited<ReturnType<typeof labUsers>>,admin:Staff;
const q=()=>db as unknown as Queryable;
const run=<T>(fn:(t:Queryable)=>Promise<T>)=>tx(q(),fn);
/** OK, VALIDATION (zod), a LabError code, or the code a database function raised. */
const code=async(p:Promise<unknown>)=>p.then(()=>'OK',(e:{name?:string;code?:string;message?:string})=>e.name==='ZodError'?'VALIDATION':e.code&&/^[A-Z][A-Z_]+$/.test(e.code)?e.code:(e.message??'').match(/[A-Z][A-Z0-9_]{3,}/)?.[0]??e.message);
const shift=(days:number)=>{const d=new Date(`${todayBangkok()}T00:00:00Z`);d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
const staff=()=>u.staff as Staff;

beforeAll(async()=>{db=await testDatabase();u=await labUsers(db);admin=await addUser(db,'APP_ADMIN','synthetic.stock.admin') as Staff;},120_000);
afterAll(async()=>{await db.close();});

async function master(suffix:string,o:{trackLot?:boolean;trackExpiry?:boolean;minimumStock?:number}={}){
 const cat=await run(t=>svc.createCategory(t,staff(),{name:`SYNTHETIC น้ำยา ${suffix}`}));
 const a=await run(t=>svc.createLocation(t,staff(),{code:`f${suffix}a`,name:'ตู้เย็น 4°C ชั้น 1',storageCondition:'2-8°C'}));
 const b=await run(t=>svc.createLocation(t,staff(),{code:`F${suffix}B`,name:'ตู้เย็น 4°C ชั้น 2',storageCondition:null}));
 const item=await run(t=>svc.createItem(t,staff(),{itemCode:`SYN-${suffix}`,name:`SYNTHETIC Extraction kit ${suffix}`,categoryId:cat.id,unit:'kit',minimumStock:o.minimumStock??2,expiryWarningDays:90,
  trackLot:o.trackLot??true,trackExpiry:o.trackExpiry??true,locationIds:[a.id]}));
 return {cat:cat.id,a:a.id,b:b.id,item:item.id};
}
const workspaceItem=async(itemId:string,user:Staff=staff())=>(await run(t=>svc.stockWorkspace(t,user))).items.find(i=>i.id===itemId)!;

describe('stock ledger (Stock-BM rules)',()=>{
 it('receives lots, upper-cases location codes, keeps one lot per item + lot number and refuses a different expiry for it',async()=>{
  const m=await master('r1');
  const loc=(await run(t=>svc.stockWorkspace(t,staff()))).locations.find(l=>l.id===m.a)!;
  expect(loc.code).toBe('FR1A');
  await run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'L-A',expiryDate:shift(200),quantity:5,locationId:m.a}));
  await run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'L-A',expiryDate:shift(200),quantity:3,locationId:m.a}));
  expect(await code(run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'L-A',expiryDate:shift(201),quantity:1,locationId:m.a})))).toBe('STOCK_LOT_EXPIRY_MISMATCH');
  expect(await code(run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:null,expiryDate:shift(200),quantity:1,locationId:m.a})))).toBe('STOCK_LOT_REQUIRED');
  expect(await code(run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'L-B',expiryDate:null,quantity:1,locationId:m.a})))).toBe('STOCK_EXPIRY_REQUIRED');
  const item=await workspaceItem(m.item);
  expect(item.lots).toHaveLength(1);
  expect(item.lots[0]).toMatchObject({lotNumber:'L-A',totalOnHand:8,usableOnHand:8,expiryState:'ok'});
  expect(item.isLowStock).toBe(false);
 });

 it('an item without lot tracking receives into NO-LOT without expiry',async()=>{
  const m=await master('r2',{trackLot:false,trackExpiry:false});
  await run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'ignored',expiryDate:shift(10),quantity:4,locationId:m.a}));
  const item=await workspaceItem(m.item);
  expect(item.lots[0]).toMatchObject({lotNumber:'NO-LOT',expiryDate:null,expiryState:'none',totalOnHand:4});
  expect(await code(run(t=>svc.createItem(t,staff(),{itemCode:'SYN-BAD',name:'x',categoryId:m.cat,unit:'kit',minimumStock:0,expiryWarningDays:90,trackLot:false,trackExpiry:true})))).toBe('STOCK_EXPIRY_NEEDS_LOT');
 });

 it('issue follows FEFO: another lot or location needs a reason, an expired lot needs confirmation, and stock cannot go below zero',async()=>{
  const m=await master('i1');
  await run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'LATE',expiryDate:shift(300),quantity:5,locationId:m.a}));
  await run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'EARLY',expiryDate:shift(100),quantity:5,locationId:m.a}));
  await run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'EARLY',expiryDate:shift(100),quantity:2,locationId:m.b}));
  const lots=(await workspaceItem(m.item)).lots;
  expect(lots.map(l=>l.lotNumber)).toEqual(['EARLY','LATE']);
  const early=lots[0].id,late=lots[1].id;
  // FEFO suggests EARLY at the first location (location id order among equal lots); the other location of the same lot also needs a reason
  const suggestedLocation=[m.a,m.b].sort()[0],otherLocation=suggestedLocation===m.a?m.b:m.a;
  expect(await code(run(t=>svc.issueStock(t,staff(),{lotId:late,locationId:m.a,quantity:1})))).toBe('STOCK_OVERRIDE_REASON_REQUIRED');
  expect(await code(run(t=>svc.issueStock(t,staff(),{lotId:early,locationId:otherLocation,quantity:1})))).toBe('STOCK_OVERRIDE_REASON_REQUIRED');
  await run(t=>svc.issueStock(t,staff(),{lotId:late,locationId:m.a,quantity:1,overrideReason:'ใช้ lot ที่เปิดแล้ว'}));
  await run(t=>svc.issueStock(t,staff(),{lotId:early,locationId:suggestedLocation,quantity:1,purpose:null}));
  expect(await code(run(t=>svc.issueStock(t,staff(),{lotId:early,locationId:m.b,quantity:99,overrideReason:'x'})))).toBe('STOCK_INSUFFICIENT');
  expect(await code(run(t=>svc.issueStock(t,staff(),{lotId:early,locationId:m.a,quantity:0})))).toBe('VALIDATION');
  const item=await workspaceItem(m.item);
  expect(item.totalOnHand).toBe(10);

  // an expired lot: issue needs confirmation, then may be written off as "ทิ้ง — หมดอายุ"
  const m2=await master('i2');
  await run(t=>svc.receiveStock(t,staff(),{itemId:m2.item,lotNumber:'OLD',expiryDate:shift(-1),quantity:3,locationId:m2.a}));
  await run(t=>svc.receiveStock(t,staff(),{itemId:m2.item,lotNumber:'OLD',expiryDate:shift(-1),quantity:2,locationId:m2.b}));
  const old=(await workspaceItem(m2.item)).lots[0];
  expect(old).toMatchObject({expiryState:'expired',totalOnHand:5,usableOnHand:0});
  expect((await workspaceItem(m2.item)).isLowStock).toBe(true);
  expect(await code(run(t=>svc.issueStock(t,staff(),{lotId:old.id,locationId:m2.a,quantity:1})))).toBe('STOCK_EXPIRED_CONFIRM_REQUIRED');
  await run(t=>svc.issueStock(t,staff(),{lotId:old.id,locationId:m2.a,quantity:1,expiredConfirmed:true}));
  const discarded=await run(t=>svc.discardExpiredLot(t,staff(),old.id,{note:'SYNTHETIC write-off'}));
  expect(discarded.results.map(r=>r.quantity).sort()).toEqual([2,2]);
  expect((await workspaceItem(m2.item)).lots[0].totalOnHand).toBe(0);
  expect(await code(run(t=>svc.discardExpiredLot(t,staff(),old.id,{})))).toBe('STOCK_LOT_EMPTY');
  const ws=await run(t=>svc.stockWorkspace(t,staff()));
  expect(ws.transactions.filter(t=>t.purpose==='ทิ้ง — หมดอายุ')).toHaveLength(2);
  expect(await code(run(t=>svc.discardExpiredLot(t,staff(),early,{})))).toBe('STOCK_LOT_NOT_EXPIRED');
 });

 it('move, adjust (reason, never negative) and reverse once; the ledger cannot be edited',async()=>{
  const m=await master('m1');
  const rec=await run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'L1',expiryDate:shift(400),quantity:4,locationId:m.a}));
  const lot=(await workspaceItem(m.item)).lots[0].id;
  expect(await code(run(t=>svc.moveStock(t,staff(),{lotId:lot,fromLocationId:m.a,toLocationId:m.a,quantity:1})))).toBe('STOCK_MOVE_SAME_LOCATION');
  expect(await code(run(t=>svc.moveStock(t,staff(),{lotId:lot,fromLocationId:m.a,toLocationId:m.b,quantity:5})))).toBe('STOCK_INSUFFICIENT');
  await run(t=>svc.moveStock(t,staff(),{lotId:lot,fromLocationId:m.a,toLocationId:m.b,quantity:3}));
  expect((await workspaceItem(m.item)).lots[0].balances.map(b=>[b.locationId,b.onHand]).sort()).toEqual([[m.a,1],[m.b,3]].sort());
  expect(await code(run(t=>svc.adjustStock(t,staff(),{lotId:lot,locationId:m.a,quantity:-2,note:'นับจริงขาด'})))).toBe('STOCK_NEGATIVE');
  expect(await code(run(t=>svc.adjustStock(t,staff(),{lotId:lot,locationId:m.a,quantity:-1,note:'  '})))).toBe('VALIDATION');
  await run(t=>svc.adjustStock(t,staff(),{lotId:lot,locationId:m.a,quantity:-1,note:'นับจริงขาด'}));
  // the receipt cannot be reversed now: its 4 units at A are no longer there
  expect(await code(run(t=>svc.reverseTransaction(t,staff(),rec.transactionId,{reason:'รับผิด'})))).toBe('STOCK_NEGATIVE');
  const ws=await run(t=>svc.stockWorkspace(t,staff()));
  const adjust=ws.transactions.find(t=>t.transactionType==='adjustment'&&t.lines[0]?.lotId===lot)!;
  expect(adjust.canReverse).toBe(true);
  const rev=await run(t=>svc.reverseTransaction(t,staff(),adjust.id,{reason:'ปรับผิด'}));
  expect(await code(run(t=>svc.reverseTransaction(t,staff(),adjust.id,{reason:'ซ้ำ'})))).toBe('STOCK_ALREADY_REVERSED');
  expect(await code(run(t=>svc.reverseTransaction(t,staff(),rev.transactionId,{reason:'ซ้ำ'})))).toBe('STOCK_REVERSAL_OF_REVERSAL');
  const after=await run(t=>svc.stockWorkspace(t,staff()));
  expect(after.transactions.find(t=>t.id===adjust.id)).toMatchObject({reversedByTransactionId:rev.transactionId,canReverse:false});
  expect(after.transactions.find(t=>t.id===rev.transactionId)).toMatchObject({canReverse:false,note:'ปรับผิด'});
  expect(await code(db.query('UPDATE stock_movement_line SET quantity=100 WHERE transaction_id=$1',[rev.transactionId]))).not.toBe('OK');
  expect(await code(db.query('DELETE FROM stock_transaction WHERE id=$1',[rev.transactionId]))).not.toBe('OK');
 });

 it('corrects a lot number / expiry with a reason and refuses a duplicate lot number',async()=>{
  const m=await master('l1');
  await run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'A1',expiryDate:shift(300),quantity:1,locationId:m.a}));
  await run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'A2',expiryDate:shift(300),quantity:1,locationId:m.a}));
  const [a1]=(await workspaceItem(m.item)).lots.filter(l=>l.lotNumber==='A1');
  expect(await code(run(t=>svc.updateLot(t,staff(),a1.id,{lotNumber:'A2',expiryDate:shift(300),reason:'พิมพ์ผิด'})))).toBe('STOCK_LOT_DUPLICATE');
  expect(await code(run(t=>svc.updateLot(t,staff(),a1.id,{lotNumber:'A1X',expiryDate:null,reason:'พิมพ์ผิด'})))).toBe('STOCK_EXPIRY_REQUIRED');
  expect(await run(t=>svc.updateLot(t,staff(),a1.id,{lotNumber:'A1',expiryDate:shift(300),reason:'ไม่เปลี่ยน'}))).toMatchObject({changed:false});
  expect(await run(t=>svc.updateLot(t,staff(),a1.id,{lotNumber:'A1X',expiryDate:shift(20),reason:'พิมพ์ผิด'}))).toMatchObject({changed:true});
  const lot=(await workspaceItem(m.item)).lots.find(l=>l.id===a1.id)!;
  expect(lot).toMatchObject({lotNumber:'A1X',expiryDate:shift(20),expiryState:'expiring'});
  const log=(await db.query<{action:string;detail:Record<string,unknown>}>("SELECT action,detail FROM stock_audit_log WHERE entity_id=$1",[a1.id])).rows;
  expect(log).toEqual([{action:'stock.lot.update',detail:{before:{lotNumber:'A1',expiryDate:shift(300)},after:{lotNumber:'A1X',expiryDate:shift(20)},reason:'พิมพ์ผิด'}}]);
  expect((await db.query<{action:string}>("SELECT action FROM audit_chain WHERE resource_id=$1",[a1.id])).rows.map(r=>r.action)).toEqual(['STOCK_LOT_UPDATE']);
 });

 it('master data: tracking locked after movements, items/locations in use are deactivated not deleted, code reuse after deactivation',async()=>{
  const m=await master('d1');
  await run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'Z',expiryDate:shift(300),quantity:1,locationId:m.a}));
  expect(await code(run(t=>svc.updateItem(t,staff(),m.item,{trackExpiry:false})))).toBe('STOCK_TRACKING_LOCKED');
  expect(await code(run(t=>svc.deleteItem(t,staff(),m.item)))).toBe('STOCK_ITEM_IN_USE');
  expect(await code(run(t=>svc.deleteLocation(t,staff(),m.a)))).toBe('STOCK_LOCATION_IN_USE');
  expect(await code(run(t=>svc.deleteCategory(t,staff(),m.cat)))).toBe('STOCK_CATEGORY_IN_USE');
  expect(await code(run(t=>svc.createLocation(t,staff(),{code:'fd1a',name:'ซ้ำ'})))).toBe('STOCK_LOCATION_CODE_TAKEN');
  await run(t=>svc.updateLocation(t,staff(),m.a,{isActive:false}));
  await run(t=>svc.createLocation(t,staff(),{code:'FD1A',name:'ตู้ใหม่'}));
  expect(await code(run(t=>svc.receiveStock(t,staff(),{itemId:m.item,lotNumber:'Z',expiryDate:shift(300),quantity:1,locationId:m.a})))).toBe('STOCK_LOCATION_NOT_FOUND');
  await run(t=>svc.updateItem(t,staff(),m.item,{minimumStock:5,name:'ชื่อใหม่',locationIds:[m.b]}));
  const item=await workspaceItem(m.item);
  expect(item).toMatchObject({minimumStock:5,name:'ชื่อใหม่',locationIds:[m.b],isLowStock:true});
  const unused=await run(t=>svc.createItem(t,staff(),{itemCode:'SYN-D1-UNUSED',name:'x',categoryId:m.cat,unit:'box',minimumStock:0,expiryWarningDays:30,trackLot:true,trackExpiry:true}));
  await run(t=>svc.deleteItem(t,staff(),unused.id));
  expect(await code(run(t=>svc.createItem(t,staff(),{itemCode:'SYN-D1-UNUSED',name:'x',categoryId:m.cat,unit:'box',minimumStock:0,expiryWarningDays:30,trackLot:true,trackExpiry:true})))).toBe('OK');
  expect(await code(run(t=>svc.createItem(t,staff(),{itemCode:'SYN-d1',name:'x',categoryId:m.cat,unit:'box',minimumStock:0,expiryWarningDays:30,trackLot:true,trackExpiry:true})))).toBe('STOCK_ITEM_CODE_TAKEN');
 });

 it('vendors: V#### codes, unique name and tax id, deactivation needs a reason, stale edits refused, items map to vendors',async()=>{
  const v1=await run(t=>svc.createVendor(t,staff(),{name:'SYNTHETIC Vendor One',taxId:'0105555000001'}));
  const v2=await run(t=>svc.createVendor(t,staff(),{name:'SYNTHETIC Vendor Two'}));
  expect(v1.code).toMatch(/^V\d{4}$/);expect(v2.code>v1.code).toBe(true);
  expect(await code(run(t=>svc.createVendor(t,staff(),{name:'synthetic vendor one '})))).toBe('STOCK_VENDOR_NAME_TAKEN');
  expect(await code(run(t=>svc.createVendor(t,staff(),{name:'Other',taxId:'0105555000001'})))).toBe('STOCK_VENDOR_TAX_TAKEN');
  expect(await code(run(t=>svc.createVendor(t,staff(),{name:'Bad tax',taxId:'123'})))).toBe('VALIDATION');
  const listed=(await run(t=>svc.listVendors(t,staff()))).find(v=>v.id===v1.id)!;
  await run(t=>svc.updateVendor(t,staff(),v1.id,{phone:'02-000-0000',expectedUpdatedAt:listed.updatedAt}));
  expect(await code(run(t=>svc.updateVendor(t,staff(),v1.id,{phone:'1',expectedUpdatedAt:listed.updatedAt})))).toBe('STALE_VERSION');
  expect(await code(run(t=>svc.setVendorActive(t,staff(),v2.id,{isActive:false})))).toBe('STOCK_REASON_REQUIRED');
  await run(t=>svc.setVendorActive(t,staff(),v2.id,{isActive:false,note:'เลิกขาย'}));
  const m=await master('v1');
  await run(t=>svc.updateItem(t,staff(),m.item,{vendorIds:[v1.id]}));
  const ws=await run(t=>svc.stockWorkspace(t,staff()));
  expect(ws.items.find(i=>i.id===m.item)!.vendorIds).toEqual([v1.id]);
  expect(ws.vendorOptions.find(v=>v.id===v2.id)!.isActive).toBe(false);
 });

 it('permissions: LAB_STAFF and APP_ADMIN write, the auditor reads only, ANC has no access; the database refuses a non-stock actor',async()=>{
  const m=await master('p1');
  await run(t=>svc.receiveStock(t,admin,{itemId:m.item,lotNumber:'P',expiryDate:shift(300),quantity:2,locationId:m.a}));
  const ws=await run(t=>svc.stockWorkspace(t,u.auditor as Staff));
  expect(ws.items.find(i=>i.id===m.item)!.totalOnHand).toBe(2);
  expect(ws.transactions.every(t=>!t.canReverse)).toBe(true);
  expect(await code(run(t=>svc.receiveStock(t,u.auditor as Staff,{itemId:m.item,lotNumber:'P',expiryDate:shift(300),quantity:1,locationId:m.a})))).toBe('FORBIDDEN');
  expect(await code(run(t=>svc.stockWorkspace(t,u.anc as Staff)))).toBe('FORBIDDEN');
  expect(await code(run(t=>svc.createCategory(t,u.anc as Staff,{name:'x'})))).toBe('FORBIDDEN');
  // the ledger functions check the actor themselves (an auditor called directly is refused)
  expect(await code(run(t=>t.query('SELECT stock_receive($1,$2,$3,$4,$5,NULL,NULL,$6)',[m.item,'P',shift(300),1,m.a,u.auditor.id])))).toBe('STOCK_ACTOR_REQUIRED');
 });
});
