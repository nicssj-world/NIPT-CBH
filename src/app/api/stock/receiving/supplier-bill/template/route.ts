import {NextResponse,type NextRequest} from "next/server";
import {need} from "../../../../../../../packages/lab/core";
import {buildSupplierBillTemplate} from "../../../../../../../packages/stock/supplier-codes";
import {protect} from "../../../../../../server/http";
import {stockError} from "../../../../../../server/stock";

/** Blank supplier Bill workbook in the exact import format (worksheet "Bill", 9 columns) — BM .../supplier-bill/template. */
export async function GET(request:NextRequest){try{const user=await protect(request,"stock.read");need(user,"stock.write");
 return new NextResponse(new Uint8Array(buildSupplierBillTemplate()),{headers:{"Content-Type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "Content-Disposition":'attachment; filename="supplier-bill-template.xlsx"',"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}catch(e){return stockError(e);}}
