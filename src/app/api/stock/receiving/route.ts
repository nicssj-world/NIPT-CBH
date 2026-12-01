import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import * as rcv from "../../../../../packages/stock/receiving";
import {protect} from "../../../../server/http";
import {stockError,noStore} from "../../../../server/stock";

// รับของแบบใบส่งของ: vendors, invoices, receipts with their assessment, items and locations.
export async function GET(request:NextRequest){try{const user=await protect(request,"stock.read");
 return NextResponse.json(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return rcv.receivingWorkspace(db,user);}),{headers:noStore});}catch(e){return stockError(e);}}
