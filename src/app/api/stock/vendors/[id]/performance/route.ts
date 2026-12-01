import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import * as ev from "../../../../../../../packages/stock/evaluation";
import {protect} from "../../../../../../server/http";
import {stockError,noStore} from "../../../../../../server/stock";

// Live vendor performance of one fiscal year (?fy= พ.ศ.).
export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){try{const user=await protect(request,"stock.read");const {id}=await params;const q=Number(request.nextUrl.searchParams.get("fy"));
 return NextResponse.json(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return ev.vendorPerformance(db,user,id,q);}),{headers:noStore});}catch(e){return stockError(e);}}
