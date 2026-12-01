import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {reviewSupplierCode} from "../../../../../../packages/stock/supplier-codes";
import {receivingWorkspace} from "../../../../../../packages/stock/receiving";
import {readJson} from "../../../../../server/http";
import {stockMutation} from "../../../../../server/stock";

/** Approve / reject a pending mapping, or revoke an approved one (BM: Admin; NIPT: LAB_STAFF, Owner 2026-12-01). */
export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_SUPPLIER_CODE_REVIEW",async user=>{const {id}=await params;const body=await readJson(request,65536);
 return withTransaction(async db=>{await reviewSupplierCode(db,user,id,body);return {receiving:await receivingWorkspace(db,user)};});});}
