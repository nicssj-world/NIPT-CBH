import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {issueBatch} from "../../../../../../packages/stock/scan";
import {readJson} from "../../../../../server/http";
import {stockMutation} from "../../../../../server/stock";

/** ตัดหลายรายการ: one issue per line; a failed line does not undo the others. */
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_ISSUE_BATCH",async user=>{const body=await readJson(request,65536);return withTransaction(db=>issueBatch(db,user,body));},201);}
