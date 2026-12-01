import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../../packages/db/connection";
import {vendorPerformance} from "../../../../../../../../packages/stock/evaluation";
import {listVendorIssues} from "../../../../../../../../packages/stock/receiving";
import {buildVendorPerformanceCsv} from "../../../../../../../../packages/stock/csv";
import {protect} from "../../../../../../../server/http";
import {stockError} from "../../../../../../../server/stock";

/** BM vendors/[id]/performance/export: CSV of the 8 criteria of one fiscal year (?fy=) and the vendor's issues. */
export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){try{const user=await protect(request,"stock.read");const {id}=await params,fy=Number(request.nextUrl.searchParams.get("fy"));
 const [perf,issues]=await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return [await vendorPerformance(db,user,id,fy),await listVendorIssues(db,user,id)] as const;});
 return new NextResponse(buildVendorPerformanceCsv(perf,issues),{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":`attachment; filename="vendor-${perf.vendor.vendorCode}-${perf.fiscalYear}.csv"`,
  "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}catch(e){return stockError(e);}}
