import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {updateVendor} from "../../../../../../packages/stock/service";
import {readJson} from "../../../../../server/http";
import {stockMutation} from "../../../../../server/stock";

export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_VENDOR_UPDATE",async user=>{const {id}=await params,body=await readJson(request);return withTransaction(db=>updateVendor(db,user,id,body));});}
