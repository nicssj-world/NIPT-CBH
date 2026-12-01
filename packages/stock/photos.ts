import {z} from 'zod';
import type {Queryable} from '../db/connection';
import {LabError,assertSession,audit,need,uuid,type Staff} from '../lab/core';
import {sniffImage,imageSize,safeOriginalName,type PhotoMediaType} from '../run-photos/image';
import {MAX_PHOTO_BYTES,MAX_THUMB_BYTES,MAX_THUMB_EDGE,rootById} from '../run-photos/service';

// รูปน้ำยาและรูปตำแหน่งจัดเก็บ (Owner 2026-12-01; Stock-BM has none). Bytes go to the same storage root as the Run photos
// and are checked the same way (type sniffed from the bytes, size cap, browser-made thumbnail). An item has several photos,
// one of them the main photo (the first photo of an item becomes its main photo); a location has photos without a main one.

const caption=z.string().max(500).transform(v=>v.replace(/\r\n?/g,'\n').trim()).refine(v=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v),'CAPTION_TEXT_INVALID');
export const stockPhotoInput=z.strictObject({
 target:z.enum(['item','location']),targetId:uuid,idempotencyKey:z.string().regex(/^[A-Za-z0-9_-]{16,80}$/),caption:caption.default(''),makePrimary:z.boolean().default(false),
});
export type PreparedStockPhoto={input:z.infer<typeof stockPhotoInput>;bytes:Buffer;mediaType:PhotoMediaType;name:string;size:{width:number;height:number}|null;thumb:Buffer|null};
export type StockPhoto={id:string;caption:string;isPrimary:boolean;width:number|null;height:number|null;hasThumb:boolean;uploadedAt:string;uploadedByName:string;originalName:string};

/** Validates one file before anything is written (same checks as a Run photo). */
export function prepareStockPhoto(raw:unknown,file:{name:string;bytes:Buffer},thumb:Buffer|null):PreparedStockPhoto{
 const input=stockPhotoInput.parse(raw);
 if(!file.bytes.length)throw new LabError('EMPTY_FILE',422);
 if(file.bytes.length>MAX_PHOTO_BYTES())throw new LabError('FILE_TOO_LARGE',413);
 const mediaType=sniffImage(file.bytes);if(!mediaType)throw new LabError('UNSUPPORTED_IMAGE',415);
 let t:Buffer|null=null;
 if(thumb?.length){const tt=sniffImage(thumb),ts=tt&&imageSize(thumb,tt);
  if(thumb.length>MAX_THUMB_BYTES||!tt||!['image/jpeg','image/webp','image/png'].includes(tt)||!ts||ts.width>MAX_THUMB_EDGE||ts.height>MAX_THUMB_EDGE)throw new LabError('THUMBNAIL_INVALID',422);t=thumb;}
 return {input,bytes:file.bytes,mediaType,name:safeOriginalName(file.name,mediaType),size:imageSize(file.bytes,mediaType),thumb:t};
}

async function lockTarget(db:Queryable,target:'item'|'location',id:string){
 const found=(await db.query(`SELECT id FROM ${target==='item'?'stock_item':'stock_location'} WHERE id=$1 FOR UPDATE`,[id])).rows.length;
 if(!found)throw new LabError('NOT_FOUND',404);
}
async function stockLog(db:Queryable,user:Staff,action:string,photoId:string,detail:Record<string,unknown>,auditAction:string){
 await db.query("INSERT INTO stock_audit_log(actor_id,action,entity_type,entity_id,detail) VALUES($1,$2,'stock-photo',$3,$4)",[user.id,action,photoId,JSON.stringify(detail)]);
 await audit(db,user,auditAction,'stock_photo',photoId);
}

/** Records a photo whose bytes are already stored (and verified) under `root`. Runs inside the caller's transaction. */
export async function recordStockPhoto(db:Queryable,user:Staff,p:PreparedStockPhoto,stored:{root:{root_id:string};sha256:string;thumbSha256:string|null}){
 await assertSession(db,user);need(user,'stock.write');
 const replay=(await db.query<{id:string;sha256:string}>('SELECT id,sha256 FROM stock_photo WHERE idempotency_key=$1',[p.input.idempotencyKey])).rows[0];
 if(replay){if(replay.sha256!==stored.sha256)throw new LabError('IDEMPOTENCY_KEY_REUSED',409);return {photoId:replay.id,replayed:true};}
 const {target,targetId}=p.input;await lockTarget(db,target,targetId);
 const column=target==='item'?'item_id':'location_id';
 const same=(await db.query<{id:string}>(`SELECT id FROM stock_photo WHERE ${column}=$1 AND sha256=$2 AND removed_at IS NULL`,[targetId,stored.sha256])).rows[0];
 if(same)throw new LabError('STOCK_PHOTO_DUPLICATE',409,{photoId:same.id});
 const primary=target==='item'&&(p.input.makePrimary||!(await db.query('SELECT 1 FROM stock_photo WHERE item_id=$1 AND is_primary',[targetId])).rows.length);
 if(primary)await db.query('UPDATE stock_photo SET is_primary=false WHERE item_id=$1 AND is_primary',[targetId]);
 const id=(await db.query<{id:string}>(`INSERT INTO stock_photo(${column},root_id,sha256,byte_size,media_type,width,height,thumb_sha256,thumb_bytes,original_name,caption,is_primary,idempotency_key,uploaded_by)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,[targetId,stored.root.root_id,stored.sha256,p.bytes.length,p.mediaType,p.size?.width??null,p.size?.height??null,
  stored.thumbSha256,stored.thumbSha256?p.thumb!.length:null,p.name,p.input.caption,primary,p.input.idempotencyKey,user.id])).rows[0].id;
 await stockLog(db,user,'photo.upload',id,{target,targetId,sha256:stored.sha256,caption:p.input.caption,isPrimary:primary},'STOCK_PHOTO_UPLOADED');
 return {photoId:id,replayed:false};
}

const PHOTO_SELECT=`SELECT p.id,p.caption,p.is_primary,p.width,p.height,p.thumb_sha256 IS NOT NULL has_thumb,p.uploaded_at,u.display_name,p.original_name
 FROM stock_photo p JOIN app_user u ON u.id=p.uploaded_by`;
type PhotoRow={id:string;caption:string;is_primary:boolean;width:number|null;height:number|null;has_thumb:boolean;uploaded_at:Date;display_name:string;original_name:string};
const view=(r:PhotoRow):StockPhoto=>({id:r.id,caption:r.caption,isPrimary:r.is_primary,width:r.width,height:r.height,hasThumb:r.has_thumb,uploadedAt:new Date(r.uploaded_at).toISOString(),uploadedByName:r.display_name,originalName:r.original_name});
/** Photos of one item (main photo first) or one location, newest first after that. */
export async function listStockPhotos(db:Queryable,user:Staff,target:'item'|'location',targetId:string):Promise<StockPhoto[]>{
 await assertSession(db,user);need(user,'stock.read','read');
 return (await db.query<PhotoRow>(`${PHOTO_SELECT} WHERE p.${target==='item'?'item_id':'location_id'}=$1 AND p.removed_at IS NULL ORDER BY p.is_primary DESC,p.uploaded_at DESC,p.id`,[uuid.parse(targetId)])).rows.map(view);
}

async function lockedPhoto(db:Queryable,id:string){
 const p=(await db.query<{id:string;item_id:string|null;location_id:string|null;is_primary:boolean;removed_at:Date|null}>('SELECT id,item_id,location_id,is_primary,removed_at FROM stock_photo WHERE id=$1 FOR UPDATE',[uuid.parse(id)])).rows[0];
 if(!p||p.removed_at)throw new LabError('NOT_FOUND',404);return p;
}
/** Makes one photo of an item its main photo. */
export async function setPrimaryStockPhoto(db:Queryable,user:Staff,id:string){
 await assertSession(db,user);need(user,'stock.write');
 const p=await lockedPhoto(db,id);
 if(!p.item_id)throw new LabError('STOCK_PHOTO_NOT_ITEM',409);
 if(!p.is_primary){
  await db.query('UPDATE stock_photo SET is_primary=false WHERE item_id=$1 AND is_primary',[p.item_id]);
  await db.query('UPDATE stock_photo SET is_primary=true WHERE id=$1',[p.id]);
  await stockLog(db,user,'photo.primary',p.id,{itemId:p.item_id},'STOCK_PHOTO_PRIMARY');
 }
 return {photoId:p.id};
}
/** Takes a photo off the item or location (the record stays). When it was the main photo, the newest remaining photo takes its place. */
export async function removeStockPhoto(db:Queryable,user:Staff,id:string){
 await assertSession(db,user);need(user,'stock.write');
 const p=await lockedPhoto(db,id);
 await db.query('UPDATE stock_photo SET removed_at=now(),removed_by=$2,is_primary=false WHERE id=$1',[p.id,user.id]);
 let promoted:string|null=null;
 if(p.is_primary&&p.item_id){
  promoted=(await db.query<{id:string}>('SELECT id FROM stock_photo WHERE item_id=$1 AND removed_at IS NULL ORDER BY uploaded_at DESC,id LIMIT 1',[p.item_id])).rows[0]?.id??null;
  if(promoted)await db.query('UPDATE stock_photo SET is_primary=true WHERE id=$1',[promoted]);
 }
 await stockLog(db,user,'photo.remove',p.id,{itemId:p.item_id,locationId:p.location_id,wasPrimary:p.is_primary,newPrimary:promoted},'STOCK_PHOTO_REMOVED');
 return {photoId:p.id,newPrimary:promoted};
}
/** File lookup for the authenticated photo endpoint (stock photos show no patient data, so viewing is not audited). */
export async function stockPhotoForServing(db:Queryable,user:Staff,id:string,variant:'thumb'|'original'){
 await assertSession(db,user);need(user,'stock.read','read');
 const p=(await db.query<{id:string;root_id:string;sha256:string;thumb_sha256:string|null;media_type:PhotoMediaType;removed_at:Date|null}>('SELECT id,root_id,sha256,thumb_sha256,media_type,removed_at FROM stock_photo WHERE id=$1',[uuid.parse(id)])).rows[0];
 if(!p||p.removed_at)throw new LabError('NOT_FOUND',404);
 const root=await rootById(db,p.root_id);if(!root)throw new LabError('NOT_FOUND',404);
 // Without a thumbnail the original is served (an item list must still show something).
 const thumb=variant==='thumb'&&!!p.thumb_sha256;
 return {rootPath:root.root_path,hash:thumb?p.thumb_sha256!:p.sha256,mediaType:thumb?null:p.media_type,id:p.id};
}
