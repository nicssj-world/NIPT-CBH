import {type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import * as rcv from "../../../../../../../packages/stock/receiving";
import {readJson} from "../../../../../../server/http";
import {stockMutation} from "../../../../../../server/stock";

// ปิดแบบรับไม่ครบ: each outstanding line becomes a quantity issue.
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_INVOICE_CLOSE_SHORT",async user=>{const {id}=await params;const body=await readJson(request,65536);return withTransaction(db=>rcv.closeInvoiceShort(db,user,id,body));});}
