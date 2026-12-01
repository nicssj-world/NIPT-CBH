import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {LabError,need} from "../../../../../../packages/lab/core";
import {MAX_PHOTO_BYTES,MAX_THUMB_BYTES,uploadRoot} from "../../../../../../packages/run-photos/service";
import {putPhoto} from "../../../../../../packages/run-photos/store";
import {prepareStockPhoto,recordStockPhoto} from "../../../../../../packages/stock/photos";
import {boundedBody} from "../../../../../server/run-photos";
import {stockMutation} from "../../../../../server/stock";

// One photo per request, like the Run photos: the proxy is bypassed for this path (src/proxy.ts) because it would buffer and
// cut bodies above 10 MB; this handler enforces its own cap. Bytes are written and verified before the record exists.
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_PHOTO_UPLOAD",async user=>{
 need(user,"stock.write");
 const body=await boundedBody(request,MAX_PHOTO_BYTES()+MAX_THUMB_BYTES+256*1024);
 const form=await new Response(new Uint8Array(body),{headers:{"content-type":request.headers.get("content-type")??""}}).formData().catch(()=>{throw new LabError("FILE_REQUIRED",422);});
 const file=form.get("file"),thumb=form.get("thumb"),meta=form.get("meta");
 if(!(file instanceof File)||typeof meta!=="string")throw new LabError("FILE_REQUIRED",422);
 let raw:unknown;try{raw=JSON.parse(meta);}catch{throw new LabError("FILE_REQUIRED",422);}
 const prepared=prepareStockPhoto(raw,{name:file.name,bytes:Buffer.from(await file.arrayBuffer())},thumb instanceof File&&thumb.size?Buffer.from(await thumb.arrayBuffer()):null);
 const root=await withTransaction(db=>uploadRoot(db));
 const original=await putPhoto(root.root_path,prepared.bytes);
 const thumbHash=prepared.thumb?(await putPhoto(root.root_path,prepared.thumb)).hash:null;
 return withTransaction(db=>recordStockPhoto(db,user,prepared,{root,sha256:original.hash,thumbSha256:thumbHash}));
},201);}
