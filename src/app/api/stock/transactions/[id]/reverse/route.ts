import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import {reverseTransaction} from "../../../../../../../packages/stock/service";
import {readJson} from "../../../../../../server/http";
import {stockMutation} from "../../../../../../server/stock";

/** ยกเลิกรายการ: a reversal with a reason, once per transaction. */
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_REVERSE",async user=>{const {id}=await params,body=await readJson(request);return withTransaction(db=>reverseTransaction(db,user,id,body));},201);}
