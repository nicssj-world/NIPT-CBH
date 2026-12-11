/** Thai text for an EQA registration refusal. A field-format refusal (VALIDATION_ERROR) names the field when the server says which one. */
export const EQA_MESSAGES:Record<string,string>={
 EQA_REQUIRES_NEW_LAB_DIRECT_CASE:"เลข LN หรือ Hospital No. นี้มีอยู่ในระบบแล้ว ใช้ซ้ำไม่ได้ ตรวจเลขจากบัตร Referral อีกครั้ง",
 COLLECTION_DATE_FUTURE:"วันที่เก็บตัวอย่างเป็นวันในอนาคต",
 EQA_LN_HALOS_FORMAT:"รูปแบบ LN Halos ไม่ถูกต้อง ตัวอย่าง 26B261103950 (ปี B วันที่ yymmdd เลขรัน 3 หลัก)",
 EQA_LN_HALOS_RANGE_900_999:"LN Halos ของ EQA ต้องมีเลขรัน 900-999 (เลข 001-899 เป็นของผู้ป่วย)",
 EQA_LN_HALOS_DATE_INVALID:"วันที่ใน LN Halos ไม่ถูกต้อง",
 EQA_LN_HALOS_IN_USE:"LN Halos นี้ถูกใช้แล้ว",
 EQA_CASE_HAS_PATIENT_EVIDENCE:"รายการนี้มีข้อมูลผู้ป่วยจริงอยู่แล้ว จัดเป็น EQA ไม่ได้"
};
export const EQA_LN_FORMAT_MESSAGE="รูปแบบเลข LN ไม่ถูกต้อง (ต้องเป็นตัวเลข 10 หลัก)";

export function eqaRegisterMessage(code:string,issues?:{path:string;message:string}[]):string|null{
 if(code==='VALIDATION_ERROR'&&issues?.some(i=>i.path==='ln'))return EQA_LN_FORMAT_MESSAGE;
 return EQA_MESSAGES[code]??null;
}
