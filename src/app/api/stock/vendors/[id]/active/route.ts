import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import {setVendorActive} from "../../../../../../../packages/stock/service";
import {readJson} from "../../../../../../server/http";
import {stockMutation} from "../../../../../../server/stock";

/** เปิด / ปิดใช้งานผู้ขาย; closing needs a reason. */
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_VENDOR_ACTIVE",async user=>{const {id}=await params,body=await readJson(request);return withTransaction(db=>setVendorActive(db,user,id,body));});}
