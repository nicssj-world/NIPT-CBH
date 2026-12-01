import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import {vendorTrend} from "../../../../../../../packages/stock/evaluation";
import {protect} from "../../../../../../server/http";
import {stockError,noStore} from "../../../../../../server/stock";

/** แนวโน้ม 5 ปีงบประมาณ up to ?fy= (พ.ศ.). */
export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){try{const user=await protect(request,"stock.read");const {id}=await params,fy=Number(request.nextUrl.searchParams.get("fy"));
 return NextResponse.json(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return vendorTrend(db,user,id,fy);}),{headers:noStore});}catch(e){return stockError(e);}}
