import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import {getPhoto} from "../../../../../../../packages/run-photos/store";
import {evidenceForServing} from "../../../../../../../packages/stock/issue-evidence";
import {protect} from "../../../../../../server/http";
import {stockError} from "../../../../../../server/stock";

// Same serving rules as the photos: authenticated, never a public file, private/no-store, sniff-proof, sandboxed.
export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){try{
 const user=await protect(request),{id}=await params,download=request.nextUrl.searchParams.get("download")==="1";
 const f=await withTransaction(db=>evidenceForServing(db,user,id));
 const bytes=await getPhoto(f.rootPath,f.hash);
 const inline=!download&&["image/jpeg","image/png","image/webp","application/pdf"].includes(f.mediaType);
 const ascii=f.name.normalize("NFC").replace(/[^A-Za-z0-9._ -]/g,"_").slice(0,150);
 return new NextResponse(new Uint8Array(bytes),{headers:{"Content-Type":f.mediaType,"Content-Length":String(bytes.length),
  "Content-Disposition":`${inline?"inline":"attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name.normalize("NFC"))}`,
  "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"}});
}catch(e){return stockError(e);}}
