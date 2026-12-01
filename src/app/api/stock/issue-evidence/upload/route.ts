import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {LabError,need} from "../../../../../../packages/lab/core";
import {MAX_PHOTO_BYTES,uploadRoot} from "../../../../../../packages/run-photos/service";
import {putPhoto} from "../../../../../../packages/run-photos/store";
import {prepareEvidence,recordEvidence} from "../../../../../../packages/stock/issue-evidence";
import {boundedBody} from "../../../../../server/run-photos";
import {stockMutation} from "../../../../../server/stock";

// หลักฐานประกอบปัญหาผู้ขาย: one file per request (image or PDF). Like the photo uploads, the proxy is bypassed for this path
// (src/proxy.ts) and the handler enforces its own cap; bytes are written and verified before the record exists.
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_ISSUE_EVIDENCE_UPLOAD",async user=>{
 need(user,"stock.write");
 const body=await boundedBody(request,MAX_PHOTO_BYTES()+256*1024);
 const form=await new Response(new Uint8Array(body),{headers:{"content-type":request.headers.get("content-type")??""}}).formData().catch(()=>{throw new LabError("FILE_REQUIRED",422);});
 const file=form.get("file"),meta=form.get("meta");
 if(!(file instanceof File)||typeof meta!=="string")throw new LabError("FILE_REQUIRED",422);
 let raw:unknown;try{raw=JSON.parse(meta);}catch{throw new LabError("FILE_REQUIRED",422);}
 const prepared=prepareEvidence(raw,{name:file.name,bytes:Buffer.from(await file.arrayBuffer())});
 const root=await withTransaction(db=>uploadRoot(db));
 const stored=await putPhoto(root.root_path,prepared.bytes);
 return withTransaction(db=>recordEvidence(db,user,prepared,{root,sha256:stored.hash}));
},201);}
