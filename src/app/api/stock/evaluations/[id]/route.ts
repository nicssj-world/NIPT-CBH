import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import * as ev from "../../../../../../packages/stock/evaluation";
import {protect,readJson} from "../../../../../server/http";
import {stockMutation,stockError,noStore} from "../../../../../server/stock";

export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){try{const user=await protect(request,"stock.read");const {id}=await params;
 return NextResponse.json(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return ev.getAnnualRevision(db,user,id);}),{headers:noStore});}catch(e){return stockError(e);}}
export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_ANNUAL_SAVE",async user=>{const {id}=await params;const body=await readJson(request,65536);return withTransaction(db=>ev.saveAnnualDraft(db,user,id,body));});}
