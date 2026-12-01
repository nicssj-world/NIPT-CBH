import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import {resolveScan} from "../../../../../packages/stock/scan";
import {protect,readJson} from "../../../../server/http";
import {stockError,noStore} from "../../../../server/stock";

/** สแกนบาร์โค้ดผู้ผลิต: {code, symbologyId} -> the lot or item it belongs to. A POST so a scanned code never lands in a URL. */
export async function POST(request:NextRequest){try{const user=await protect(request,"stock.read");const body=await readJson(request,8192);
 return NextResponse.json(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return resolveScan(db,user,body);}),{headers:noStore});}catch(e){return stockError(e);}}
