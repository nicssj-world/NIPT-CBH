import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../packages/db/connection";
import {stockWorkspace} from "../../../../packages/stock/service";
import {protect} from "../../../server/http";
import {stockError,noStore} from "../../../server/stock";

/** ระบบ Stock น้ำยา: the workspace (items, lots, balances, locations, vendors, latest movements). "?transactions=0" leaves out the movements. */
export async function GET(request:NextRequest){try{const user=await protect(request,"stock.read");
 const includeTransactions=request.nextUrl.searchParams.get("transactions")!=="0";
 const r=await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return stockWorkspace(db,user,{includeTransactions});});
 return NextResponse.json(r,{headers:noStore});}catch(e){return stockError(e);}}
