import {NextResponse,type NextRequest} from "next/server";
import {buildBoxLabelsHtml,isBoxLabelTotal} from "../../../../../packages/stock/box-label";
import {bangkokIsoDay} from "../../../../../packages/domain/thai-date";
import {LabError} from "../../../../../packages/lab/core";
import {protect} from "../../../../server/http";
import {stockError} from "../../../../server/stock";

/** ฉลากกล่อง: the printable sheet for "?total=N", dated today (Bangkok). Excluded from the app proxy CSP: this document may only style itself. */
export async function GET(request:NextRequest){try{await protect(request,"stock.write",{},"write");
 const raw=request.nextUrl.searchParams.get("total")??"",total=/^\d{1,3}$/.test(raw)?Number(raw):Number.NaN;
 if(!isBoxLabelTotal(total))throw new LabError("STOCK_BOX_LABEL_TOTAL_INVALID",422);
 return new NextResponse(buildBoxLabelsHtml(total,bangkokIsoDay()),{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'","Referrer-Policy":"no-referrer"}});}catch(e){return stockError(e);}}
