import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import {listStockPhotos} from "../../../../../packages/stock/photos";
import {protect} from "../../../../server/http";
import {stockError,noStore} from "../../../../server/stock";

/** Photos of one item ("?item=") or one location ("?location="). */
export async function GET(request:NextRequest){try{const user=await protect(request,"stock.read");const p=request.nextUrl.searchParams;
 const target=p.get("item")?"item" as const:"location" as const,id=p.get("item")??p.get("location")??"";
 return NextResponse.json(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return listStockPhotos(db,user,target,id);}),{headers:noStore});}catch(e){return stockError(e);}}
