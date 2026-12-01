import {type NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import * as rcv from "../../../../../packages/stock/receiving";
import {readJson} from "../../../../server/http";
import {stockMutation} from "../../../../server/stock";

// A draft receipt with its lines; the page confirms it right after.
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_RECEIPT_CREATE",async user=>{const body=await readJson(request,65536);return withTransaction(db=>rcv.createReceiptDraft(db,user,body));},201);}
