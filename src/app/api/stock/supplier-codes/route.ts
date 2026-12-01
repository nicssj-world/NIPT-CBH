import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import {requestSupplierCodes} from "../../../../../packages/stock/supplier-codes";
import {receivingWorkspace} from "../../../../../packages/stock/receiving";
import {readJson} from "../../../../server/http";
import {stockMutation} from "../../../../server/stock";

/** Remember a supplier Bill code -> item mapping (BM /api/receiving/supplier-codes); LAB_STAFF mappings are approved at once. */
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_SUPPLIER_CODE_CREATE",async user=>{const body=await readJson(request,65536);
 return withTransaction(async db=>{const result=await requestSupplierCodes(db,user,body);return {...result,receiving:await receivingWorkspace(db,user)};});},201);}
