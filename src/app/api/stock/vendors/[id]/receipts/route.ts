import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import * as ev from "../../../../../../../packages/stock/evaluation";
import {protect} from "../../../../../../server/http";
import {stockError,noStore} from "../../../../../../server/stock";

export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){try{const user=await protect(request,"stock.read");const {id}=await params;
 return NextResponse.json(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return ev.vendorReceipts(db,user,id);}),{headers:noStore});}catch(e){return stockError(e);}}
