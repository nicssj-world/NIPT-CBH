import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {quickIssue} from "../../../../../../packages/stock/scan";
import {readJson} from "../../../../../server/http";
import {stockMutation} from "../../../../../server/stock";

/** เบิกด่วน: the item default quantity (or 1) from the location holding most of the scanned lot. */
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_QUICK_ISSUE",async user=>{const body=await readJson(request,65536);return withTransaction(db=>quickIssue(db,user,body));},201);}
