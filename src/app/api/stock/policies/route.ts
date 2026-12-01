import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import * as ev from "../../../../../packages/stock/evaluation";
import {protect,readJson} from "../../../../server/http";
import {stockMutation,stockError,noStore} from "../../../../server/stock";

export async function GET(request:NextRequest){try{const user=await protect(request,"stock.read");
 return NextResponse.json(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return ev.listPolicies(db,user);}),{headers:noStore});}catch(e){return stockError(e);}}
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_POLICY_SAVE",async user=>{const body=await readJson(request,65536);return withTransaction(db=>ev.savePolicyProposal(db,user,body));},201);}
