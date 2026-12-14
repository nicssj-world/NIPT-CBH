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
 // รับของแบบ Invoice และประเมินผู้ขาย (round S2; BM wording where BM had Thai).
 STOCK_INVOICE_NO_TAKEN:"เลขที่ใบส่งของนี้ซ้ำสำหรับ vendor เดียวกัน",
 STOCK_INVOICE_NOT_FOUND:"ไม่พบใบส่งของ",
 STOCK_INVOICE_NOT_OPEN:"ใบส่งของปิดหรือยกเลิกแล้ว — รับเข้าหรือแก้ไขไม่ได้",
 STOCK_INVOICE_CLOSE_BY_RECEIPT:"ใบส่งของปิดเองเมื่อรับครบ หากรับไม่ครบให้ใช้ปุ่ม “ปิดแบบรับไม่ครบ”",
 STOCK_INVOICE_HAS_RECEIPTS:"ใบส่งของนี้มีใบรับเข้าแล้ว",
 STOCK_INVOICE_HAS_DRAFT_RECEIPT:"ยังมีร่างใบรับเข้าของใบส่งของนี้ — ยืนยันหรือยกเลิกร่างก่อน",
 STOCK_INVOICE_NOTHING_OUTSTANDING:"ไม่มีรายการค้างรับ ใบส่งของจะปิดเองเมื่อรับครบ",
 STOCK_INVOICE_LINE_STARTED:"ไม่สามารถแก้ไขจำนวนที่คาดไว้หลังเริ่มรับสินค้าได้",
 STOCK_RECEIPT_NOT_FOUND:"ไม่พบใบรับเข้า",
 STOCK_RECEIPT_NOT_DRAFT:"แก้ไขได้เฉพาะใบรับเข้าที่ยังเป็นร่าง",
 STOCK_RECEIPT_EMPTY:"ต้องมีรายการรับเข้าอย่างน้อย 1 รายการ",
 STOCK_RECEIPT_NO_TAKEN:"เลขที่ใบรับเข้านี้ซ้ำ",
 STOCK_RECEIPT_NOT_CONFIRMED:"ใบรับเข้านี้ยังไม่ได้ยืนยัน",
 STOCK_RECEIPT_INVOICE_REQUIRED:"ต้องระบุใบส่งของเมื่อผูกรายการรับเข้ากับ invoice line",
 STOCK_RECEIPT_INVOICE_VENDOR:"ใบส่งของและ vendor ของใบรับเข้าไม่ตรงกัน",
 STOCK_RECEIPT_INVOICE_LINE:"รายการรับเข้าไม่ตรงกับใบส่งของที่เลือก",
 STOCK_RECEIPT_INVOICE_ITEM:"item ของรายการรับเข้าไม่ตรงกับ item ที่จับคู่ไว้ในใบส่งของ",
 STOCK_RECEIPT_LOT_MISMATCH:"Lot ที่เลือกไม่ตรงกับ item หรือ Lot number ของรายการ",
 STOCK_RECEIVED_DATE_FUTURE:"วันที่รับต้องไม่อยู่ในอนาคต",
 STOCK_TOR_MISMATCH:"ข้อมูล TOR ในรายการรับเข้าไม่ตรงกับการคำนวณจากวันรับและวันหมดอายุ",
 STOCK_TOR_REASON_REQUIRED:"สินค้าอายุคงเหลือไม่เกิน 6 เดือน (ไม่ผ่านเกณฑ์ TOR) — กรุณาระบุเหตุผลการยอมรับให้ครบถ้วน",
 STOCK_ASSESSMENT_NOT_FOUND:"ไม่พบการประเมินการรับสินค้า",
 STOCK_ASSESSMENT_REQUIRED:"กรุณาตอบการประเมินให้ครบทุกข้อ",
 STOCK_ASSESSMENT_REASON_INVALID:"เหตุผลที่ยอมรับสินค้าไม่ถูกต้อง",
 STOCK_ASSESSMENT_REASON_REQUIRED:"มีรายการผิดปกติ — กรุณาเลือกเหตุผลที่ยอมรับสินค้า",
 STOCK_ASSESSMENT_NOTE_REQUIRED:"มีรายการผิดปกติ — กรุณาระบุหมายเหตุ",
 STOCK_ASSESSMENT_REASON_NOT_ALLOWED:"ไม่มีรายการผิดปกติ — ไม่ต้องเลือกเหตุผลที่ยอมรับสินค้า",
 STOCK_ASSESSMENT_OTHER_REASON_REQUIRED:"กรุณาระบุรายละเอียดเหตุผลอื่น",
 STOCK_ASSESSMENT_ALREADY_COMPLETED:"การประเมินนี้บันทึกไปแล้ว",
 STOCK_ASSESSMENT_NOT_COMPLETED:"การประเมินนี้ยังไม่ได้บันทึก",
 STOCK_ASSESSMENT_UNCHANGED:"ไม่มีข้อมูลที่เปลี่ยน",
 STOCK_ISSUE_NOT_FOUND:"ไม่พบปัญหานี้",
 STOCK_ISSUE_DESCRIPTION_REQUIRED:"กรุณาระบุรายละเอียดปัญหา",
 STOCK_ISSUE_RESOLUTION_REQUIRED:"กรุณาเลือกการแก้ไขและระบุรายละเอียด",
 STOCK_ISSUE_NOT_OPEN:"ปัญหานี้ไม่อยู่ในสถานะรอดำเนินการ",
 STOCK_ISSUE_CANCEL_REASON_INVALID:"เหตุผลการยกเลิกไม่ถูกต้อง",
 STOCK_ISSUE_CANCEL_NOTE_REQUIRED:"กรุณาระบุรายละเอียดเหตุผลอื่น",
 STOCK_ISSUE_ALREADY_CANCELLED:"ปัญหานี้ถูกยกเลิกไปแล้ว",
 STOCK_VENDOR_INVOICE_INVALID:"ใบส่งของไม่ใช่ของผู้ขายรายนี้",
 STOCK_VENDOR_RECEIPT_INVALID:"ใบรับเข้าไม่ใช่ของผู้ขายรายนี้",
 STOCK_POLICY_NOT_FOUND:"ไม่พบนโยบายการประเมินที่ใช้กับปีงบประมาณนี้",
 STOCK_POLICY_FROZEN:"นโยบายที่อนุมัติแล้วแก้ไขไม่ได้ — สร้างข้อเสนอเวอร์ชันใหม่",
 STOCK_POLICY_INPUT_INVALID:"ข้อมูลนโยบายไม่ถูกต้อง",
 STOCK_POLICY_CRITERIA_INCOMPLETE:"กรุณาระบุเกณฑ์ให้ครบและไม่ซ้ำ",
 STOCK_POLICY_WEIGHT_TOTAL:"น้ำหนักรวมต้องเท่ากับ 100",
 STOCK_POLICY_NOT_PROPOSED:"อนุมัติได้เฉพาะนโยบายที่เป็นข้อเสนอ",
 STOCK_POLICY_INCOMPLETE:"นโยบายยังไม่ครบ (เกณฑ์ผ่าน ความครอบคลุม หรือน้ำหนัก)",
 STOCK_POLICY_OVERLAP:"ช่วงปีงบประมาณซ้อนกับนโยบายที่อนุมัติแล้ว",
 STOCK_POLICY_VERSION_TAKEN:"เวอร์ชันนโยบายนี้มีอยู่แล้ว",
 STOCK_POLICY_NOT_APPROVED:"นโยบายการประเมินยังไม่ได้อนุมัติ — ยังออกรายงานอย่างเป็นทางการไม่ได้",
 STOCK_USER_NOT_FOUND:"ไม่พบผู้ใช้ที่มีสิทธิ์ stock",
 STOCK_POSITION_INVALID:"ตำแหน่งยาวเกิน 200 ตัวอักษร",
 STOCK_SIGNATURE_INVALID:"ลายเซ็นต้องเป็นไฟล์ PNG",
 STOCK_SIGNER_INACTIVE:"ผู้ลงนามไม่มีสิทธิ์ stock หรือถูกปิดใช้งาน",
 STOCK_SIGNER_POSITION_REQUIRED:"ผู้ลงนามยังไม่ได้ระบุตำแหน่ง",
 STOCK_FISCAL_YEAR_INVALID:"ปีงบประมาณต้องเป็น พ.ศ.",
 STOCK_ANNUAL_REVISION_NOT_FOUND:"ไม่พบรายงานประเมิน",
 STOCK_ANNUAL_REVISION_IMMUTABLE:"รายงานที่ออกแล้วแก้ไขไม่ได้ — สร้างฉบับแก้ไขใหม่",
 STOCK_ANNUAL_INPUT_INVALID:"ข้อมูลรายงานไม่ถูกต้อง",
 STOCK_ANNUAL_EVIDENCE_STALE:"ข้อมูลหลักฐานเปลี่ยนไปแล้ว — กด “ดึงข้อมูลล่าสุด” ก่อนออกรายงาน",
 STOCK_ANNUAL_COVERAGE_LOW:"การประเมินการรับสินค้ายังไม่ครบตามความครอบคลุมขั้นต่ำของนโยบาย",
 STOCK_ANNUAL_SIGNERS_REQUIRED:"กรุณาเลือกผู้ประเมิน ผู้ทบทวน และผู้อนุมัติ",
 STOCK_ANNUAL_SIGNATURE_MISSING:"ผู้ลงนามบางคนยังไม่มีลายเซ็นในระบบ",
 STOCK_ANNUAL_NO_APPLICABLE_CRITERIA:"ไม่มีเกณฑ์ที่มีข้อมูลในปีงบประมาณนี้",
 STOCK_FOLLOWUP_NOT_FOUND:"ไม่พบรายการติดตาม",
 STOCK_FOLLOWUP_INVALID:"ข้อมูลการติดตามไม่ถูกต้อง",
 STOCK_FOLLOWUP_OWNER_INVALID:"ผู้รับผิดชอบต้องเป็นผู้ใช้ที่มีสิทธิ์ stock",
 STOCK_FOLLOWUP_PLAN_REQUIRED:"กรุณาระบุผู้รับผิดชอบ วันครบกำหนด และแผนการแก้ไข",
 STOCK_FOLLOWUP_RESOLUTION_REQUIRED:"กรุณาระบุผลการแก้ไขก่อนปิด",
 STOCK_EVIDENCE_TYPE:"รับเฉพาะรูป (JPEG, PNG, WebP, HEIC) หรือ PDF",
 STOCK_EVIDENCE_ISSUE_CLOSED:"แนบหลักฐานได้เฉพาะปัญหาที่ยังเปิดอยู่",
 STOCK_QUICK_ISSUE_EXPIRED:"Lot นี้หมดอายุแล้ว ต้องตัดผ่านหน้า manual issue",
 STOCK_BARCODE_TAKEN:"บาร์โค้ดนี้ผูกกับรายการอื่นแล้ว",
 STOCK_BOX_LABEL_TOTAL_INVALID:"จำนวนทั้งหมดต้องเป็นตัวเลข 1–200 กล่อง",STOCK_BOX_LABEL_DATE_INVALID:"วันที่รับไม่ถูกต้อง",
 // Supplier Bill import (round S4): BM's own text, with row numbers and codes, travels in details.message.
 STOCK_BILL_INVALID:"ไฟล์ Bill ไม่ถูกต้อง",
 STALE_VERSION:"ข้อมูลเปลี่ยนไปแล้ว กรุณาโหลดข้อมูลใหม่ก่อนบันทึก",
 FORBIDDEN:"ไม่มีสิทธิ์ทำรายการนี้",
 NOT_FOUND:"ไม่พบรายการ",
};
const VALIDATION:Record<string,string>={
 VENDOR_TAX_ID_INVALID:"เลขประจำตัวผู้เสียภาษีต้องเป็นตัวเลข 13 หลัก",VENDOR_TAX_BRANCH_INVALID:"รหัสสาขาต้องเป็นตัวเลข 5 หลัก",VENDOR_EMAIL_INVALID:"อีเมลไม่ถูกต้อง",
 SUPPLIER_CODE_REQUIRED:"กรุณาระบุ RDTH Code หรือ Material No.",
 TEXT_INVALID:"ข้อความมีอักขระควบคุม",CAPTION_TEXT_INVALID:"คำอธิบายภาพมีอักขระควบคุม",
};
/** The stock code of an error: a LabError code, or the code a stock_* database function raised. */
export const stockCode=(error:unknown)=>error instanceof LabError?error.code:error instanceof Error?(/^(STOCK_[A-Z_]+)/.exec(error.message)?.[1]??error.message):"";
export function stockError(error:unknown){
 if(error instanceof ZodError){const own=error.issues.map(x=>x.message).find(x=>VALIDATION[x]);
  return NextResponse.json({code:"VALIDATION_ERROR",error:own?VALIDATION[own]:"ข้อมูลไม่ครบหรือไม่ถูกต้อง กรุณาตรวจช่องที่ต้องกรอก",issues:error.issues.map(x=>({path:x.path.join("."),message:x.message}))},{status:422,headers:noStore});}
 const code=stockCode(error);
 if(MESSAGES[code]){const status=error instanceof LabError?error.status:code==="FORBIDDEN"?403:code.endsWith("_NOT_FOUND")?404:409;
  const own=code==="STOCK_BILL_INVALID"&&error instanceof LabError?(error.details as {message?:unknown}|undefined)?.message:undefined;
  if(typeof own==="string")return NextResponse.json({code,error:own},{status,headers:noStore});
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
