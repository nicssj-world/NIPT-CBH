import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import * as rcv from "../../../../../../../packages/stock/receiving";
import {protect,readJson} from "../../../../../../server/http";
import {stockMutation,stockError,noStore} from "../../../../../../server/stock";

export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){try{const user=await protect(request,"stock.read");const {id}=await params;
 return NextResponse.json(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return rcv.listVendorIssues(db,user,id);}),{headers:noStore});}catch(e){return stockError(e);}}
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_VENDOR_ISSUE_OPEN",async user=>{const {id}=await params;const body=await readJson(request,65536);return withTransaction(db=>rcv.openVendorIssue(db,user,id,body));},201);}
