import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import {stockWorkspace} from "../../../../../packages/stock/service";
import {buildBalancesCsv,buildMovementsCsv,filterByVendor} from "../../../../../packages/stock/csv";
import {protect} from "../../../../server/http";
import {stockError} from "../../../../server/stock";

/** BM /api/stock/export: CSV of balances or movements, optionally for the items of one vendor. */
export async function GET(request:NextRequest){try{const user=await protect(request,"stock.read");const p=request.nextUrl.searchParams,movements=p.get("report")==="movements";
 const ws=filterByVendor(await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return stockWorkspace(db,user);}),p.get("vendorId"));
 return new NextResponse(movements?buildMovementsCsv(ws):buildBalancesCsv(ws),{headers:{"Content-Type":"text/csv; charset=utf-8",
  "Content-Disposition":`attachment; filename="${movements?"nipt-stock-movements.csv":"nipt-stock-balances.csv"}"`,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}catch(e){return stockError(e);}}
