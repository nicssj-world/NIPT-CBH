import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import {getPhoto} from "../../../../../../../packages/run-photos/store";
import {PHOTO_EXTENSION,BROWSER_RENDERABLE,sniffImage,type PhotoMediaType} from "../../../../../../../packages/run-photos/image";
import {stockPhotoForServing} from "../../../../../../../packages/stock/photos";
import {protect} from "../../../../../../server/http";
import {stockError} from "../../../../../../server/stock";

// Same serving rules as the Run photos: authenticated, never a public file, private/no-store, sniff-proof, sandboxed.
export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){try{
 const user=await protect(request),{id}=await params,variant=request.nextUrl.searchParams.get("variant")==="thumb"?"thumb":"original",download=request.nextUrl.searchParams.get("download")==="1";
 const f=await withTransaction(db=>stockPhotoForServing(db,user,id,variant));
 const bytes=await getPhoto(f.rootPath,f.hash);
 const type:PhotoMediaType|null=f.mediaType??sniffImage(bytes);
 const inline=!download&&!!type&&BROWSER_RENDERABLE.has(type);
 const name=`stock-photo-${f.id.slice(0,8)}${variant==="thumb"?"-thumb":""}.${type?PHOTO_EXTENSION[type]:"bin"}`;
 return new NextResponse(new Uint8Array(bytes),{headers:{"Content-Type":type??"application/octet-stream","Content-Length":String(bytes.length),
  "Content-Disposition":`${inline?"inline":"attachment"}; filename="${name}"`,
  "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox","X-Photo-SHA256":f.hash}});
}catch(e){return stockError(e);}}
