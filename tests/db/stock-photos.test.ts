import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {randomUUID} from 'node:crypto';
import {testDatabase} from '../helpers/database';
import {tx,labUsers} from '../helpers/lab';
import {photoRoots,syntheticJpeg,syntheticThumb} from '../helpers/photos';
import * as svc from '../../packages/stock/service';
import * as photos from '../../packages/stock/photos';
import {uploadRoot} from '../../packages/run-photos/service';
import {putPhoto,getPhoto} from '../../packages/run-photos/store';
import type {Queryable} from '../../packages/db/connection';
import type {Staff} from '../../packages/lab/core';

// รูปน้ำยา / รูปตำแหน่ง (Owner 2026-12-01): several photos per item with one main photo; photos of a location.
let db:PGlite,u:Awaited<ReturnType<typeof labUsers>>,roots:Awaited<ReturnType<typeof photoRoots>>;
const q=()=>db as unknown as Queryable;
const run=<T>(fn:(t:Queryable)=>Promise<T>)=>tx(q(),fn);
const staff=()=>u.staff as Staff;
const code=async(p:Promise<unknown>)=>p.then(()=>'OK',(e:{name?:string;code?:string;message?:string})=>e.name==='ZodError'?'VALIDATION':e.code??e.message);
beforeAll(async()=>{db=await testDatabase();u=await labUsers(db);roots=await photoRoots();},120_000);
afterAll(async()=>{await db.close();await roots.close();});

/** Plays the upload route: validate, write + verify bytes under the root, then record in one transaction. */
async function upload(user:Staff,target:'item'|'location',targetId:string,o:{bytes?:Buffer;makePrimary?:boolean;key?:string;thumb?:Buffer|null}={}){
 const prepared=photos.prepareStockPhoto({target,targetId,idempotencyKey:o.key??randomUUID().replaceAll('-',''),caption:'SYNTHETIC กล่องน้ำยา',makePrimary:o.makePrimary??false},
  {name:'IMG_0001.jpg',bytes:o.bytes??syntheticJpeg(1200,900,2048)},o.thumb===undefined?syntheticThumb():o.thumb);
 const root=await run(t=>uploadRoot(t));
 const original=await putPhoto(root.root_path,prepared.bytes);
 const thumb=prepared.thumb?(await putPhoto(root.root_path,prepared.thumb)).hash:null;
 return run(t=>photos.recordStockPhoto(t,user,prepared,{root,sha256:original.hash,thumbSha256:thumb}));
}

describe('stock photos',()=>{
 it('the first item photo becomes the main photo; another can be made main; removing the main promotes the newest remaining',async()=>{
  const cat=await run(t=>svc.createCategory(t,staff(),{name:'SYNTHETIC รูป'}));
  const item=await run(t=>svc.createItem(t,staff(),{itemCode:'SYN-PH-1',name:'SYNTHETIC Library kit',categoryId:cat.id,unit:'kit',minimumStock:0,expiryWarningDays:90,trackLot:true,trackExpiry:true}));
  const p1=await upload(staff(),'item',item.id);
  const p2=await upload(staff(),'item',item.id);
  let list=await run(t=>photos.listStockPhotos(t,staff(),'item',item.id));
  expect(list.map(p=>[p.id,p.isPrimary])).toEqual([[p1.photoId,true],[p2.photoId,false]]);
  const p3=await upload(staff(),'item',item.id,{makePrimary:true});
  list=await run(t=>photos.listStockPhotos(t,staff(),'item',item.id));
  expect(list.filter(p=>p.isPrimary).map(p=>p.id)).toEqual([p3.photoId]);
  await run(t=>photos.setPrimaryStockPhoto(t,staff(),p2.photoId));
  const ws=await run(t=>svc.stockWorkspace(t,u.auditor as Staff));
  expect(ws.items.find(i=>i.id===item.id)).toMatchObject({primaryPhotoId:p2.photoId,photoCount:3});
  const removed=await run(t=>photos.removeStockPhoto(t,staff(),p2.photoId));
  expect(removed.newPrimary).toBe(p3.photoId);
  list=await run(t=>photos.listStockPhotos(t,staff(),'item',item.id));
  expect(list.map(p=>p.id)).toEqual([p3.photoId,p1.photoId]);
  expect(await code(run(t=>photos.stockPhotoForServing(t,staff(),p2.photoId,'original')))).toBe('NOT_FOUND');
  // two main photos for one item are impossible in the database itself
  expect(await code(db.query('UPDATE stock_photo SET is_primary=true WHERE id=$1',[p1.photoId]))).not.toBe('OK');
 });

 it('location photos have no main photo; replays return the same photo; the same bytes twice and non-images are refused; permissions',async()=>{
  const loc=await run(t=>svc.createLocation(t,staff(),{code:'SYN-PH-LOC',name:'ตู้แช่แข็ง -20°C'}));
  const bytes=syntheticJpeg(800,600,1024),key=randomUUID().replaceAll('-','');
  const a=await upload(staff(),'location',loc.id,{bytes,key,makePrimary:true});
  expect(await upload(staff(),'location',loc.id,{bytes,key})).toEqual({photoId:a.photoId,replayed:true});
  expect(await code(upload(staff(),'location',loc.id,{bytes}))).toBe('STOCK_PHOTO_DUPLICATE');
  expect(await code(upload(staff(),'location',loc.id,{bytes:Buffer.from('not an image')}))).toBe('UNSUPPORTED_IMAGE');
  const list=await run(t=>photos.listStockPhotos(t,staff(),'location',loc.id));
  expect(list).toHaveLength(1);expect(list[0].isPrimary).toBe(false);
  expect(await code(run(t=>photos.setPrimaryStockPhoto(t,staff(),a.photoId)))).toBe('STOCK_PHOTO_NOT_ITEM');
  const f=await run(t=>photos.stockPhotoForServing(t,u.auditor as Staff,a.photoId,'original'));
  expect((await getPhoto(f.rootPath,f.hash)).equals(bytes)).toBe(true);
  const noThumb=await upload(staff(),'location',loc.id,{thumb:null});
  const served=await run(t=>photos.stockPhotoForServing(t,staff(),noThumb.photoId,'thumb'));
  expect(served.mediaType).toBe('image/jpeg');
  expect((await run(t=>svc.stockWorkspace(t,staff()))).locations.find(l=>l.id===loc.id)!.photoCount).toBe(2);
  expect(await code(upload(u.auditor as Staff,'location',loc.id))).toBe('FORBIDDEN');
  expect(await code(run(t=>photos.listStockPhotos(t,u.anc as Staff,'location',loc.id)))).toBe('FORBIDDEN');
  expect(await code(run(t=>photos.removeStockPhoto(t,u.auditor as Staff,a.photoId)))).toBe('FORBIDDEN');
  const log=(await db.query<{action:string}>("SELECT action FROM stock_audit_log WHERE entity_type='stock-photo' AND entity_id=$1",[a.photoId])).rows.map(r=>r.action);
  expect(log).toEqual(['photo.upload']);
 });
});
