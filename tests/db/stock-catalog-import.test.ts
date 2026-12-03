import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {testDatabase,addUser} from '../helpers/database';
import {tx} from '../helpers/lab';
import {importCatalog,CATALOG_ITEMS} from '../../packages/stock/catalog-import';
import type {Queryable} from '../../packages/db/connection';
import type {Staff} from '../../packages/lab/core';

// Packing list PKL691202001/002 (Owner 2026-12-03): master data only, safe to run twice.
let db:PGlite,admin:Staff;
const q=()=>db as unknown as Queryable;
const count=async(t:string)=>Number((await db.query<{n:number}>(`SELECT count(*)::int n FROM ${t}`)).rows[0].n);
beforeAll(async()=>{db=await testDatabase();admin=await addUser(db,'APP_ADMIN','synthetic.catalog.admin') as Staff;},120_000);
afterAll(async()=>{await db.close();});

describe('stock catalog import',()=>{
 it('dry run writes nothing',async()=>{
  const r=await tx(q(),t=>importCatalog(t,admin,{apply:false}));
  expect(r.items.created).toHaveLength(CATALOG_ITEMS.length);
  expect(await count('stock_item')).toBe(0);expect(await count('stock_vendor')).toBe(0);expect(await count('stock_category')).toBe(0);
 });
 it('apply creates categories, vendor, items linked to the vendor; no lots, stock or locations',async()=>{
  const r=await tx(q(),t=>importCatalog(t,admin,{apply:true}));
  expect(r.items.created).toHaveLength(CATALOG_ITEMS.length);
  expect(await count('stock_item')).toBe(17);expect(await count('stock_category')).toBe(2);expect(await count('stock_vendor')).toBe(1);
  expect(await count('stock_item_vendor')).toBe(17);expect(await count('stock_lot')).toBe(0);expect(await count('stock_movement_line')).toBe(0);expect(await count('stock_location')).toBe(0);
  const row=(await db.query<Record<string,unknown>>("SELECT * FROM stock_item WHERE item_code='Q10212'")).rows[0];
  expect(row).toMatchObject({track_lot:true,track_expiry:false,catalog_no:'Q10212',unit:'Box'});
  const kit=(await db.query<Record<string,unknown>>("SELECT * FROM stock_item WHERE item_code='MFG030009-B3'")).rows[0];
  expect(kit).toMatchObject({track_expiry:true,storage_condition:'2-8°C',catalog_no:'MFG030009'});
 });
 it('a second run creates nothing and leaves an edited item alone',async()=>{
  await db.query("UPDATE stock_item SET minimum_stock=4 WHERE item_code='PCR-05-C'");
  const r=await tx(q(),t=>importCatalog(t,admin,{apply:true}));
  expect(r.items.created).toEqual([]);expect(r.items.existing).toHaveLength(17);expect(r.vendor).toBe('existing');
  expect(await count('stock_item')).toBe(17);expect(Number((await db.query<{m:string}>("SELECT minimum_stock m FROM stock_item WHERE item_code='PCR-05-C'")).rows[0].m)).toBe(4);
 });
});
