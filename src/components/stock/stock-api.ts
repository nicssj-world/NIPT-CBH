"use client";
import {csrf} from "../p2/shared";
import {LabFailure} from "../p4/lab-api";
import {notifySavedCommand} from "../shared/save-notice";
import {makeThumbnail,newKey} from "../run-photos/photo-client";

/** JSON call to the stock API (GET without body; POST / PATCH / DELETE with the CSRF token). Keeps the server's Thai message. */
export async function stockApi<T>(path:string,method:"GET"|"POST"|"PATCH"|"DELETE"="GET",body?:unknown):Promise<T>{
 const write=method!=="GET";
 const r=await fetch(path,{method,cache:"no-store",headers:write?{"content-type":"application/json","x-csrf-token":csrf()}:{},...(write&&body!==undefined?{body:JSON.stringify(body)}:{})});
 const d=await r.json().catch(()=>({}));
 if(!r.ok)throw new LabFailure(d.code??"REQUEST_FAILED",d.error??"ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง",d.details,r.status);
 if(write)notifySavedCommand(path,body);
 return d as T;
}
export const errorText=(e:unknown,fallback="ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง")=>e instanceof LabFailure?e.text:fallback;

/** One photo per request (same as the Run photos); the browser makes the thumbnail, the original is sent untouched. */
export async function uploadStockPhoto(file:File,meta:{target:"item"|"location";targetId:string;caption?:string;makePrimary?:boolean}){
 const thumb=await makeThumbnail(file);
 const form=new FormData();
 form.append("meta",JSON.stringify({...meta,caption:meta.caption??"",makePrimary:meta.makePrimary??false,idempotencyKey:newKey()}));
 form.append("file",file,file.name||"photo.jpg");if(thumb)form.append("thumb",thumb.blob,"thumb.jpg");
 const r=await fetch("/api/stock/photos/upload",{method:"POST",cache:"no-store",headers:{"x-csrf-token":csrf()},body:form});
 const d=await r.json().catch(()=>({}));
 if(!r.ok)throw new LabFailure(d.code??"REQUEST_FAILED",d.error??"อัปโหลดไม่สำเร็จ กรุณาลองอีกครั้ง",d.details,r.status);
 return d as {photoId:string;replayed:boolean};
}
export const stockPhotoUrl=(id:string,variant:"thumb"|"original")=>`/api/stock/photos/${id}/file?variant=${variant}`;

/** หลักฐานประกอบปัญหาผู้ขาย: one image or PDF per request. */
export async function uploadIssueEvidence(file:File,issueId:string){
 const form=new FormData();form.append("meta",JSON.stringify({issueId,idempotencyKey:newKey()}));form.append("file",file,file.name||"evidence");
 const r=await fetch("/api/stock/issue-evidence/upload",{method:"POST",cache:"no-store",headers:{"x-csrf-token":csrf()},body:form});
 const d=await r.json().catch(()=>({}));
 if(!r.ok)throw new LabFailure(d.code??"REQUEST_FAILED",d.error??"อัปโหลดไม่สำเร็จ กรุณาลองอีกครั้ง",d.details,r.status);
 return d as {evidenceId:string};
}

/** Supplier Bill (.xlsx): parsed and matched on the server; nothing is received until the receipt is confirmed. */
export async function importSupplierBillFile<T>(file:File,vendorId:string):Promise<T>{
 const form=new FormData();form.append("vendorId",vendorId);form.append("file",file,file.name);
 const r=await fetch("/api/stock/receiving/supplier-bill",{method:"POST",cache:"no-store",headers:{"x-csrf-token":csrf()},body:form});
 const d=await r.json().catch(()=>({}));
 if(!r.ok)throw new LabFailure(d.code??"REQUEST_FAILED",d.error??"ตรวจสอบไฟล์ไม่สำเร็จ กรุณาลองใหม่",d.details,r.status);
 return d as T;
}
