import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {updateLot} from "../../../../../../packages/stock/service";
import {readJson} from "../../../../../server/http";
import {stockMutation} from "../../../../../server/stock";

/** Lot correction (lot number / expiry) with a reason. */
export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_LOT_UPDATE",async user=>{const {id}=await params,body=await readJson(request);return withTransaction(db=>updateLot(db,user,id,body));});}
