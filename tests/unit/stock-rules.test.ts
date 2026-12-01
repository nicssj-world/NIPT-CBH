import {describe,expect,it} from 'vitest';
import {formatDate,getExpiryState,sortLotsFefo,suggestedUsableLot,isLowStock,type StockLot,type StockWorkspace} from '../../packages/stock/rules';
import {buildBalancesCsv,buildMovementsCsv,filterByVendor} from '../../packages/stock/csv';

// Ported from Stock-BM lib/bm/rules.test.ts and lib/bm/csv.test.ts (ระบบ Stock น้ำยา, Owner 2026-12-01).
const lot=(id:string,expiryDate:string|null,createdAt='2026-01-01T00:00:00Z',onHand=1):StockLot=>({id,itemId:'item',lotNumber:id,expiryDate,expiryState:getExpiryState(expiryDate,90,'2026-06-12'),
 internalQrToken:id,createdAt,totalOnHand:onHand,usableOnHand:getExpiryState(expiryDate,90,'2026-06-12')==='expired'?0:onHand,balances:[]});

describe('stock rules (Stock-BM)',()=>{
 it('classifies expiry state with item warning days',()=>{
  expect(getExpiryState(null,90,'2026-06-12')).toBe('none');
  expect(getExpiryState('2026-06-11',90,'2026-06-12')).toBe('expired');
  expect(getExpiryState('2026-06-12',90,'2026-06-12')).toBe('expiring');
  expect(getExpiryState('2026-07-01',90,'2026-06-12')).toBe('expiring');
  expect(getExpiryState('2026-09-10',90,'2026-06-12')).toBe('expiring');
  expect(getExpiryState('2026-09-11',90,'2026-06-12')).toBe('ok');
  expect(getExpiryState('2027-01-01',90,'2026-06-12')).toBe('ok');
 });
 it('sorts lots by FEFO with no-expiry last, then receipt order',()=>{
  expect(sortLotsFefo([lot('C',null),lot('A','2026-08-01'),lot('B','2026-07-01')]).map(l=>l.id)).toEqual(['B','A','C']);
  expect(sortLotsFefo([lot('Y','2026-08-01','2026-02-01T00:00:00Z'),lot('X','2026-08-01','2026-01-01T00:00:00Z')]).map(l=>l.id)).toEqual(['X','Y']);
 });
 it('suggests the first usable lot by FEFO, never an expired or empty one',()=>{
  expect(suggestedUsableLot([lot('OLD','2026-06-01'),lot('EMPTY','2026-07-01','2026-01-01T00:00:00Z',0),lot('NEXT','2026-08-01')])?.id).toBe('NEXT');
  expect(suggestedUsableLot([lot('OLD','2026-06-01')])).toBeNull();
 });
 it('an active item is low when its usable balance is at or below the minimum',()=>{
  expect(isLowStock({isActive:true,usableOnHand:2,minimumStock:2})).toBe(true);
  expect(isLowStock({isActive:true,usableOnHand:3,minimumStock:2})).toBe(false);
  expect(isLowStock({isActive:false,usableOnHand:0,minimumStock:2})).toBe(false);
 });
 it('formats date-only values and timestamps without crashing',()=>{
  expect(formatDate('2026-08-23T03:00:00.000Z')).toBe(formatDate('2026-08-23'));
  expect(formatDate('not-a-date')).toBe('-');
 });
});

const workspace=():StockWorkspace=>({categories:[],locations:[{id:'loc',code:'4C',name:'Fridge',storageCondition:null,isActive:true,photoCount:0}],vendorOptions:[],
 activeItemCount:1,lowStockItemCount:0,expiringLotCount:0,expiredLotCount:0,locationCount:1,
 items:[{id:'item',itemCode:'KIT,1',name:'น้ำยา "A"',categoryId:'cat',categoryName:'Reagent',unit:'kit',minimumStock:1,expiryWarningDays:90,defaultIssueQty:null,storageCondition:null,catalogNo:null,manufacturer:null,
  trackLot:true,trackExpiry:true,locationIds:[],vendorIds:['v1'],isActive:true,totalOnHand:2,usableOnHand:2,isLowStock:false,primaryPhotoId:null,photoCount:0,barcodes:[],
  lots:[{id:'lot',itemId:'item',lotNumber:'L1',expiryDate:null,expiryState:'none',internalQrToken:'token',createdAt:'',totalOnHand:2,usableOnHand:2,balances:[{lotId:'lot',locationId:'loc',locationCode:'4C',locationName:'Fridge',onHand:2}]}]}],
 transactions:[{id:'t1',transactionType:'issue',reference:null,purpose:'=HYPERLINK("x")',note:null,overrideReason:null,sourceTransactionId:null,reversedByTransactionId:null,createdBy:'u',createdByName:'ผู้ใช้',createdAt:'2026-06-12T03:00:00Z',canReverse:false,
  lines:[{lotId:'lot',lotNumber:'L1',itemId:'item',itemCode:'KIT,1',itemName:'น้ำยา "A"',unit:'kit',locationId:'loc',locationCode:'4C',locationName:'Fridge',quantity:-1}]}]});

describe('stock CSV (Stock-BM)',()=>{
 it('adds UTF-8 BOM and escapes Excel-sensitive values',()=>{
  const out=buildBalancesCsv(workspace());
  expect(out.charCodeAt(0)).toBe(0xfeff);
  expect(out).toContain('"KIT,1"');
  expect(out).toContain('"น้ำยา ""A"""');
 });
 it('a cell that would run as a formula is kept as text; negative quantities stay numbers',()=>{
  const out=buildMovementsCsv(workspace());
  expect(out).toContain(`"'=HYPERLINK(""x"")"`);
  expect(out).toContain(',-1,');
 });
 it('filters the items and movements of one vendor and counts again',()=>{
  expect(filterByVendor(workspace(),'v1').items).toHaveLength(1);
  const none=filterByVendor(workspace(),'other');
  expect(none.items).toHaveLength(0);expect(none.transactions).toHaveLength(0);expect(none.activeItemCount).toBe(0);expect(none.locationCount).toBe(0);
 });
});
