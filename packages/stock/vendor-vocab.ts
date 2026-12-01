// Vocabulary of receiving, receipt assessment, vendor issues and vendor evaluation — Stock-BM lib/receiving/assessment.ts,
// lib/vendors/issues.ts, lib/vendors/evaluation.ts and components/receiving/expiry-exception.tsx, labels kept. Pure: safe for client and server.

export const TOR_THRESHOLD_MONTHS=6;
export type TorExpiryCompliance='compliant'|'not_compliant'|'not_applicable';
const ISO=/^(\d{4})-(\d{2})-(\d{2})$/;
function parts(iso:string){const m=ISO.exec(iso);if(!m)throw new RangeError('ISO_DATE');const y=+m[1],mo=+m[2],d=+m[3];const dt=new Date(Date.UTC(y,mo-1,d));
 if(dt.getUTCFullYear()!==y||dt.getUTCMonth()!==mo-1||dt.getUTCDate()!==d)throw new RangeError('ISO_DATE');return {y,mo,d};}
/** BM addCalendarMonths: the same day n months later, clamped to the month's last day (matches PostgreSQL date + interval). */
export function addCalendarMonths(iso:string,months:number){
 const {y,mo,d}=parts(iso),abs=y*12+(mo-1)+months,ty=Math.floor(abs/12),tm=abs-ty*12+1,last=new Date(Date.UTC(ty,tm,0)).getUTCDate();
 return `${String(ty).padStart(4,'0')}-${String(tm).padStart(2,'0')}-${String(Math.min(d,last)).padStart(2,'0')}`;
}
export function remainingShelfLife(expiry:string|null,received:string){
 if(!expiry)return null;const e=parts(expiry),r=parts(received);
 return Math.floor((Date.UTC(e.y,e.mo-1,e.d)-Date.UTC(r.y,r.mo-1,r.d))/86400000);
}
/** TOR: the expiry must be later than the receipt date plus 6 calendar months. */
export const torExpiryCompliance=(expiry:string|null,received:string):TorExpiryCompliance=>!expiry?'not_applicable':expiry>addCalendarMonths(received,TOR_THRESHOLD_MONTHS)?'compliant':'not_compliant';

export const ACCEPTANCE_REASON_CODES=['urgent_need','consume_before_expiry','no_alternative','approved_by_authority','other'] as const;
export type AcceptanceReasonCode=(typeof ACCEPTANCE_REASON_CODES)[number];
export const ACCEPTANCE_REASON_LABELS:Record<AcceptanceReasonCode,string>={
 urgent_need:'มีความจำเป็นเร่งด่วนในการใช้งาน',consume_before_expiry:'คาดว่าสามารถใช้หมดก่อนวันหมดอายุ',no_alternative:'ไม่มีสินค้าทดแทน / ผู้ขายไม่มี Lot ที่อายุยาวกว่า',
 approved_by_authority:'ได้รับการยืนยัน/อนุมัติให้รับสินค้า',other:'อื่น ๆ',
};

export const ASSESSMENT_REASON_CODES=['urgent_need','no_alternative','usable_condition','vendor_will_correct','documentation_pending','consume_before_expiry','approved_exception','other'] as const;
export type AssessmentReasonCode=(typeof ASSESSMENT_REASON_CODES)[number];
export const ASSESSMENT_REASON_LABELS:Record<AssessmentReasonCode,string>={
 urgent_need:'จำเป็นต้องใช้เร่งด่วน',no_alternative:'ไม่มีสินค้าทดแทน',usable_condition:'ยังอยู่ในสภาพใช้งานได้',vendor_will_correct:'ผู้ขายจะดำเนินการแก้ไข',
 documentation_pending:'เอกสารอยู่ระหว่างติดตาม',consume_before_expiry:'วางแผนใช้ก่อนหมดอายุ',approved_exception:'ผู้มีอำนาจอนุมัติข้อยกเว้น',other:'เหตุผลอื่น',
};
export const ASSESSMENT_LABELS={
 productCondition:{title:'สภาพสินค้า/บรรจุภัณฑ์',options:{normal:'ปกติ',abnormal:'ชำรุด/ผิดปกติ'}},
 documentation:{title:'เอกสารประกอบ',options:{complete:'ครบ/ถูกต้อง',incomplete:'ไม่ครบ/ไม่ถูกต้อง'}},
 itemCorrectness:{title:'สินค้าที่ได้รับ',options:{correct:'ถูกต้อง',problem:'ผิดรายการ / มีปัญหา'}},
 coldChainApplicable:{title:'Cold chain applicable?',options:{false:'ไม่เกี่ยวข้อง',true:'เกี่ยวข้อง'}},
 coldChainCondition:{title:'สภาพ/อุณหภูมิ',options:{appropriate:'เหมาะสม',inappropriate:'ไม่เหมาะสม'}},
 hasComplaint:{title:'มีปัญหา/ข้อร้องเรียนหรือไม่',options:{false:'ไม่มี',true:'มี'}},
 note:{title:'หมายเหตุ'},reasonCodes:{title:'เหตุผลที่ยอมรับสินค้า'},
} as const;
export type AssessmentAnswers={productCondition:'normal'|'abnormal'|null;documentation:'complete'|'incomplete'|null;itemCorrectness:'correct'|'problem'|null;
 coldChainApplicable:boolean|null;coldChainCondition:'appropriate'|'inappropriate'|null;hasComplaint:boolean|null;note:string;reasonCodes:AssessmentReasonCode[];otherReasonDetail:string};
export const EMPTY_ASSESSMENT:AssessmentAnswers={productCondition:null,documentation:null,itemCorrectness:null,coldChainApplicable:null,coldChainCondition:null,hasComplaint:null,note:'',reasonCodes:[],otherReasonDetail:''};
export const hasAbnormalAnswer=(a:Pick<AssessmentAnswers,'productCondition'|'documentation'|'itemCorrectness'|'coldChainApplicable'|'coldChainCondition'|'hasComplaint'>)=>
 a.productCondition==='abnormal'||a.documentation==='incomplete'||a.itemCorrectness==='problem'||(a.coldChainApplicable===true&&a.coldChainCondition==='inappropriate')||a.hasComplaint===true;
/** BM assessmentIssues: the same rules the database applies, reported in Thai before a round trip. */
export function assessmentIssues(a:AssessmentAnswers){
 const out:{field:keyof AssessmentAnswers;message:string}[]=[];
 if(!a.productCondition)out.push({field:'productCondition',message:'กรุณาระบุสภาพสินค้า/บรรจุภัณฑ์'});
 if(!a.documentation)out.push({field:'documentation',message:'กรุณาระบุเอกสารประกอบ'});
 if(!a.itemCorrectness)out.push({field:'itemCorrectness',message:'กรุณาระบุสินค้าที่ได้รับ'});
 if(a.coldChainApplicable===null)out.push({field:'coldChainApplicable',message:'กรุณาระบุ Cold chain applicable'});
 if(a.coldChainApplicable===true&&!a.coldChainCondition)out.push({field:'coldChainCondition',message:'กรุณาระบุสภาพ/อุณหภูมิ'});
 if(a.hasComplaint===null)out.push({field:'hasComplaint',message:'กรุณาระบุว่ามีปัญหา/ข้อร้องเรียนหรือไม่'});
 if(hasAbnormalAnswer(a)){
  if(!a.reasonCodes.length)out.push({field:'reasonCodes',message:'มีรายการผิดปกติ — กรุณาเลือกเหตุผลที่ยอมรับสินค้า'});
  if(a.reasonCodes.includes('other')&&!a.otherReasonDetail.trim())out.push({field:'otherReasonDetail',message:'กรุณาระบุรายละเอียดเหตุผลอื่น'});
  if(!a.note.trim())out.push({field:'note',message:'มีรายการผิดปกติ — กรุณาระบุหมายเหตุ'});
 }
 return out;
}
/** BM normalizeAssessmentAnswers: the temperature answer only exists when cold chain applies; reasons only while something is abnormal. */
export function normalizeAssessment(a:AssessmentAnswers):AssessmentAnswers{
 const abnormal=hasAbnormalAnswer(a);
 return {...a,coldChainCondition:a.coldChainApplicable===true?a.coldChainCondition:null,note:a.note.trim(),reasonCodes:abnormal?[...new Set(a.reasonCodes)]:[],
  otherReasonDetail:abnormal&&a.reasonCodes.includes('other')?a.otherReasonDetail.trim():''};
}

export const VENDOR_ISSUE_TYPES=['packaging_damage','documentation_discrepancy','temperature_out_of_range','complaint','quantity_discrepancy','expiry_non_compliant','item_discrepancy','other'] as const;
export const ISSUE_RESOLUTION_ACTIONS=['vendor_replaced_goods','vendor_supplied_documents','vendor_clarified_accepted','credit_note_received','verified_no_impact','vendor_warned','other'] as const;
export const ISSUE_MANUAL_CANCEL_REASONS=['duplicate','opened_in_error','other'] as const;
export const ISSUE_TYPE_LABELS:Record<string,string>={packaging_damage:'สภาพสินค้า / บรรจุภัณฑ์',documentation_discrepancy:'เอกสารไม่ครบหรือไม่ถูกต้อง',temperature_out_of_range:'อุณหภูมิไม่เหมาะสม',
 complaint:'ข้อร้องเรียน',quantity_discrepancy:'จำนวนส่งมอบไม่ครบ',expiry_non_compliant:'อายุสินค้าไม่เป็นไปตามเกณฑ์',item_discrepancy:'รายการสินค้าไม่ถูกต้อง',other:'ปัญหาอื่น'};
export const ISSUE_SOURCE_LABELS:Record<string,string>={assessment:'ผลตรวจรับ',receipt_line:'รายการรับเข้า',invoice_closure:'ปิด Invoice แบบรับไม่ครบ',manual:'บันทึกโดยเจ้าหน้าที่'};
export const ISSUE_RESOLUTION_LABELS:Record<string,string>={vendor_replaced_goods:'ผู้ขายเปลี่ยนสินค้า',vendor_supplied_documents:'ผู้ขายส่งเอกสารเพิ่มเติม',vendor_clarified_accepted:'ผู้ขายชี้แจงและยอมรับได้',
 credit_note_received:'ได้รับใบลดหนี้',verified_no_impact:'ตรวจสอบแล้วไม่มีผลกระทบ',vendor_warned:'แจ้งเตือนผู้ขายแล้ว',other:'การแก้ไขอื่น'};
export const ISSUE_CANCEL_REASON_LABELS:Record<string,string>={duplicate:'รายการซ้ำ',opened_in_error:'เปิดรายการผิด',other:'เหตุผลอื่น',assessment_corrected:'แก้ไขผลตรวจรับแล้ว (ยกเลิกอัตโนมัติ)',invoice_reopened:'Invoice ถูกเปิดใหม่ (ยกเลิกอัตโนมัติ)'};
export const ISSUE_STATUS_LABELS:Record<string,string>={open:'รอดำเนินการ',resolved:'แก้ไขแล้ว',cancelled:'ยกเลิก'};

export const VENDOR_EVALUATION_CRITERIA=['delivery_completeness','shelf_life','product_packaging','documentation','item_correctness','cold_chain','complaint_performance','corrective_action'] as const;
export const CRITERION_LABELS:Record<string,string>={delivery_completeness:'การส่งมอบ / ความครบถ้วน',shelf_life:'อายุสินค้า ณ วันที่รับ',product_packaging:'สภาพสินค้า / บรรจุภัณฑ์',documentation:'เอกสารประกอบ',
 item_correctness:'ความถูกต้องของรายการ',cold_chain:'การควบคุมอุณหภูมิ',complaint_performance:'ข้อร้องเรียน / ปัญหา',corrective_action:'การแก้ไขปัญหา'};
export const POLICY_STATUS_LABELS:Record<string,string>={approved:'อนุมัติแล้ว',proposed:'ข้อเสนอ · รออนุมัติ',retired:'เลิกใช้แล้ว'};
export const FOLLOWUP_STATUS_LABELS:Record<string,string>={open:'เปิด',in_progress:'กำลังดำเนินการ',closed:'ปิดแล้ว'};
export const INVOICE_STATUS_LABELS:Record<string,string>={draft:'ร่าง',open:'เปิด',closed:'ปิดแล้ว',cancelled:'ยกเลิก'};
export const CLOSURE_STATE_LABELS:Record<string,string>={open:'ยังเปิดอยู่',complete:'ครบแล้ว',short_closed:'ปิดแบบรับไม่ครบ',cancelled:'ยกเลิก'};

/** Buddhist-era fiscal year (1 Oct - 30 Sep): 2026-10-01 -> 2570. */
export const fiscalYearBE=(iso:string)=>{const {y,mo}=parts(iso);return y+543+(mo>=10?1:0);};

export type PolicyProposalInput={policyId:string|null;version:string;effectiveFromFiscalYear:number;effectiveToFiscalYear:number|null;passThreshold:number;minimumCoveragePercent:number;
 coverageStartDate:string;note:string;criteria:{criterionCode:string;weight:number}[]};
/** BM policyProposalError: same rules the database applies. */
export function policyProposalError(input:PolicyProposalInput):string|null{
 if(!input.version.trim())return 'กรุณาระบุเวอร์ชันนโยบาย';
 if(!Number.isInteger(input.effectiveFromFiscalYear)||input.effectiveFromFiscalYear<2500||input.effectiveFromFiscalYear>3000)return 'ปีงบประมาณที่เริ่มใช้ต้องเป็น พ.ศ. (2500–3000)';
 if(input.effectiveToFiscalYear!==null&&(!Number.isInteger(input.effectiveToFiscalYear)||input.effectiveToFiscalYear<input.effectiveFromFiscalYear||input.effectiveToFiscalYear>3000))return 'ปีสิ้นสุดต้องไม่น้อยกว่าปีเริ่มใช้';
 for(const [value,name] of [[input.passThreshold,'เกณฑ์ผ่าน'],[input.minimumCoveragePercent,'ความครอบคลุมขั้นต่ำ']] as const)if(!Number.isFinite(value)||value<0||value>100)return `${name}ต้องอยู่ระหว่าง 0–100`;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(input.coverageStartDate))return 'กรุณาระบุวันเริ่มช่วงข้อมูล';
 if(input.criteria.length!==VENDOR_EVALUATION_CRITERIA.length||new Set(input.criteria.map(c=>c.criterionCode)).size!==VENDOR_EVALUATION_CRITERIA.length)return 'กรุณาระบุเกณฑ์ให้ครบและไม่ซ้ำ';
 if(input.criteria.some(c=>!Number.isFinite(c.weight)||c.weight<=0||c.weight>100))return 'น้ำหนักแต่ละเกณฑ์ต้องมากกว่า 0 และไม่เกิน 100';
 if(Math.abs(input.criteria.reduce((s,c)=>s+c.weight,0)-100)>0.001)return 'น้ำหนักรวมต้องเท่ากับ 100';
 return null;
}
