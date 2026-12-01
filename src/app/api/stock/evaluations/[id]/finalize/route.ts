import {type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import * as ev from "../../../../../../../packages/stock/evaluation";
import {readJson} from "../../../../../../server/http";
import {stockMutation} from "../../../../../../server/stock";

export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_ANNUAL_FINALIZE",async user=>{const {id}=await params;const body=await readJson(request,65536);return withTransaction(db=>ev.finalizeAnnual(db,user,id,body));});}
