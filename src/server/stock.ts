import {NextResponse,type NextRequest} from "next/server";
import {ZodError} from "zod";
import {withTransaction} from "../../packages/db/connection";
import {appendAudit} from "../../packages/db/audit";
import {LabError,type Staff} from "../../packages/lab/core";
import {photoError,noStore} from "./run-photos";
import {protect} from "./http";

export {noStore};
// ระบบ Stock น้ำยา (Owner 2026-12-01): Thai messages of the stock refusals. Where Stock-BM already had Thai wording it is
// kept; BM's English database messages are given in Thai with the same meaning. Photo and storage problems fall through to
// the Run photo messages (same store), everything else to the shared messages.
const MESSAGES:Record<string,string>={
 STOCK_ACTOR_REQUIRED:"บัญชีนี้ไม่มีสิทธิ์ทำรายการ stock",
 STOCK_QUANTITY_POSITIVE:"จำนวนต้องมากกว่า 0",
 STOCK_ITEM_NOT_FOUND:"ไม่พบรายการน้ำยาที่เปิดใช้งาน",
 STOCK_LOCATION_NOT_FOUND:"ไม่พบตำแหน่งจัดเก็บที่เปิดใช้งาน",
 STOCK_CATEGORY_NOT_FOUND:"ไม่พบ category ที่เปิดใช้งาน",
 STOCK_VENDOR_NOT_FOUND:"ไม่พบผู้ขายที่เลือก",
 STOCK_LOT_REQUIRED:"รายการนี้ต้องระบุ Lot number",
 STOCK_LOT_TOO_LONG:"Lot number ยาวเกิน 120 ตัวอักษร",
 STOCK_EXPIRY_REQUIRED:"รายการนี้ต้องระบุวันหมดอายุ",
 STOCK_EXPIRY_NEEDS_LOT:"การติดตามวันหมดอายุต้องติดตาม Lot ด้วย",
 STOCK_LOT_EXPIRY_MISMATCH:"Lot นี้มีอยู่แล้ว และวันหมดอายุไม่ตรงกับที่บันทึกไว้",
 STOCK_LOT_NOT_FOUND:"ไม่พบ lot",
 STOCK_LOT_DUPLICATE:"Lot number นี้ซ้ำกับ Lot อื่นของ item เดียวกัน",
 STOCK_LOT_NOT_EXPIRED:"Lot นี้ยังไม่หมดอายุ",
 STOCK_LOT_EMPTY:"Lot นี้ไม่มียอดคงเหลือแล้ว",
 STOCK_ITEM_NO_LOT_TRACKING:"รายการนี้ไม่ได้ติดตาม Lot number",
 STOCK_ITEM_NO_EXPIRY_TRACKING:"รายการนี้ไม่ได้ติดตามวันหมดอายุ",
 STOCK_INSUFFICIENT:"ของคงเหลือที่ตำแหน่งนี้ไม่พอ",
 STOCK_NEGATIVE:"ยอดคงเหลือติดลบไม่ได้",
 STOCK_EXPIRED_CONFIRM_REQUIRED:"Lot นี้หมดอายุแล้ว ต้องยืนยันก่อนเบิก",
 STOCK_OVERRIDE_REASON_REQUIRED:"ไม่ได้ใช้ Lot / ตำแหน่งที่แนะนำตาม FEFO ต้องระบุเหตุผล",
 STOCK_MOVE_SAME_LOCATION:"ตำแหน่งต้นทางและปลายทางต้องต่างกัน",
 STOCK_ADJUST_ZERO:"จำนวนที่ปรับต้องไม่เป็น 0",
 STOCK_REASON_REQUIRED:"กรุณาระบุเหตุผล",
 STOCK_REASON_TOO_LONG:"เหตุผลยาวเกิน 500 ตัวอักษร",
 STOCK_TRANSACTION_NOT_FOUND:"ไม่พบรายการเคลื่อนไหวนี้",
 STOCK_REVERSAL_OF_REVERSAL:"รายการยกเลิกไม่สามารถยกเลิกซ้ำได้",
 STOCK_ALREADY_REVERSED:"รายการนี้ถูกยกเลิกไปแล้ว",
 STOCK_TRACKING_LOCKED:"เปลี่ยนการติดตาม Lot / วันหมดอายุไม่ได้ เพราะมีการเคลื่อนไหวของ stock แล้ว",
 STOCK_CATEGORY_TAKEN:"ชื่อ category นี้มีอยู่แล้ว",
 STOCK_CATEGORY_IN_USE:"ลบ category ไม่ได้ มี item ที่ใช้ category นี้อยู่",
 STOCK_LOCATION_CODE_TAKEN:"Location code นี้มีอยู่แล้ว",
 STOCK_LOCATION_IN_USE:"ลบ location ไม่ได้ มี stock transaction ที่อ้างถึง location นี้อยู่",
 STOCK_ITEM_CODE_TAKEN:"Item code นี้มีอยู่แล้ว",
 STOCK_ITEM_IN_USE:"ลบ item ไม่ได้ เพราะมี lot ที่ถูกใช้งานใน stock แล้ว ให้ปิดใช้งานแทน",
 STOCK_VENDOR_NAME_TAKEN:"ชื่อผู้ขายนี้มีอยู่แล้ว",
 STOCK_VENDOR_TAX_TAKEN:"เลขประจำตัวผู้เสียภาษี + สาขา นี้มีผู้ขายอื่นใช้แล้ว",
 STOCK_PHOTO_DUPLICATE:"ภาพนี้ (ไฟล์เดียวกันทุกไบต์) มีอยู่แล้ว — ไม่ได้บันทึกซ้ำ",
 STOCK_PHOTO_NOT_ITEM:"ตั้งเป็นรูปหลักได้เฉพาะรูปของรายการน้ำยา",
 STALE_VERSION:"ข้อมูลเปลี่ยนไปแล้ว กรุณาโหลดข้อมูลใหม่ก่อนบันทึก",
 FORBIDDEN:"ไม่มีสิทธิ์ทำรายการนี้",
 NOT_FOUND:"ไม่พบรายการ",
};
const VALIDATION:Record<string,string>={
 VENDOR_TAX_ID_INVALID:"เลขประจำตัวผู้เสียภาษีต้องเป็นตัวเลข 13 หลัก",VENDOR_TAX_BRANCH_INVALID:"รหัสสาขาต้องเป็นตัวเลข 5 หลัก",VENDOR_EMAIL_INVALID:"อีเมลไม่ถูกต้อง",
 TEXT_INVALID:"ข้อความมีอักขระควบคุม",CAPTION_TEXT_INVALID:"คำอธิบายภาพมีอักขระควบคุม",
};
/** The stock code of an error: a LabError code, or the code a stock_* database function raised. */
export const stockCode=(error:unknown)=>error instanceof LabError?error.code:error instanceof Error?(/^(STOCK_[A-Z_]+)/.exec(error.message)?.[1]??error.message):"";
export function stockError(error:unknown){
 if(error instanceof ZodError){const own=error.issues.map(x=>x.message).find(x=>VALIDATION[x]);
  return NextResponse.json({code:"VALIDATION_ERROR",error:own?VALIDATION[own]:"ข้อมูลไม่ครบหรือไม่ถูกต้อง กรุณาตรวจช่องที่ต้องกรอก",issues:error.issues.map(x=>({path:x.path.join("."),message:x.message}))},{status:422,headers:noStore});}
 const code=stockCode(error);
 if(MESSAGES[code]){const status=error instanceof LabError?error.status:code==="FORBIDDEN"?403:code.endsWith("_NOT_FOUND")?404:409;
  return NextResponse.json({code,error:MESSAGES[code],...(error instanceof LabError&&error.details?{details:error.details}:{})},{status,headers:noStore});}
 return photoError(error);
}
/** A stock write: failures roll back; a refusal for lack of permission is audited in its own transaction. */
export async function stockMutation(request:NextRequest,operation:string,fn:(user:Staff)=>Promise<unknown>,status=200){
 let user:Staff|undefined;
 try{user=await protect(request);const result=await fn(user);return NextResponse.json(result??{ok:true},{status,headers:noStore});}
 catch(error){
  if(user&&stockCode(error)==="FORBIDDEN")await withTransaction(db=>appendAudit(db,{actorId:user!.id,action:"STOCK_DENIED",resourceType:"STOCK_OPERATION",details:{reasonCode:operation,outcome:"FORBIDDEN"}})).catch(()=>undefined);
  return stockError(error);}
}
