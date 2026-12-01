import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import {discardExpiredLot} from "../../../../../../../packages/stock/service";
import {readJson} from "../../../../../../server/http";
import {stockMutation} from "../../../../../../server/stock";

/** Write off every remaining unit of an expired lot ("ทิ้ง — หมดอายุ"). */
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_DISCARD_EXPIRED",async user=>{const {id}=await params,body=await readJson(request);return withTransaction(db=>discardExpiredLot(db,user,id,body));});}
