import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import {listVendors,createVendor} from "../../../../../packages/stock/service";
import {protect,readJson} from "../../../../server/http";
import {stockError,stockMutation,noStore} from "../../../../server/stock";

export async function GET(request:NextRequest){try{const user=await protect(request,"stock.read");
 return NextResponse.json(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return listVendors(db,user);}),{headers:noStore});}catch(e){return stockError(e);}}
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_VENDOR_CREATE",async user=>{const body=await readJson(request);return withTransaction(db=>createVendor(db,user,body));},201);}
