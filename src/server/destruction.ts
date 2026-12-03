import {NextResponse} from "next/server";
import {ZodError} from "zod";
import {LabError} from "../../packages/lab/core";
import {displayBe} from "../../packages/domain/thai-date";
import type {DestructionOverlap} from "../../packages/destruction/service";
import {p5Error,noStore} from "./p5";

export {noStore};
// บันทึกการทำลาย: Thai messages of the module's refusals; everything else falls through to the shared messages.
const MESSAGES:Record<string,string>={
 DESTRUCTION_DATE_FUTURE:"วันที่ทำลายต้องไม่อยู่ในอนาคต",
 DESTRUCTION_ALREADY_CANCELLED:"รายการนี้ถูกยกเลิกไปแล้ว",
 NOT_FOUND:"ไม่พบรายการ",
};
const VALIDATION:Record<string,string>={
 LN_HALOS_RANGE_INVALID:"เลข LN Halos มีรูปแบบ เช่น 26B261018001",
 LN_HALOS_RANGE_ORDER:"เลข LN Halos \"ถึง\" ต้องไม่น้อยกว่า \"ตั้งแต่\"",
 DESTRUCTION_REASON_REQUIRED:"กรุณาระบุเหตุผลการยกเลิก",
};
export function destructionError(error:unknown){
 if(error instanceof ZodError){const own=error.issues.map(x=>x.message).find(x=>VALIDATION[x]);
  return NextResponse.json({code:"VALIDATION_ERROR",error:own?VALIDATION[own]:"ข้อมูลไม่ครบหรือไม่ถูกต้อง กรุณาตรวจช่องที่ต้องกรอก"},{status:422,headers:noStore});}
 if(error instanceof LabError&&error.code==="DESTRUCTION_ALREADY_RECORDED"){
  const list=(error.details as DestructionOverlap[]).map(o=>`${o.from===o.to?o.from:`${o.from} – ${o.to}`} (ทำลายวันที่ ${displayBe(o.destroyedOn)} โดย ${o.createdBy})`);
  return NextResponse.json({code:error.code,error:`บันทึกไม่ได้ เลขนี้ทำลายไปแล้ว: ${list.join(", ")}`,details:error.details},{status:409,headers:noStore});}
 if(error instanceof LabError&&MESSAGES[error.code])return NextResponse.json({code:error.code,error:MESSAGES[error.code]},{status:error.status,headers:noStore});
 return p5Error(error);
}
