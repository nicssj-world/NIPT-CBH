import {type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../../packages/db/connection";
import * as ev from "../../../../../../../../packages/stock/evaluation";
import {readJson} from "../../../../../../../server/http";
import {stockMutation} from "../../../../../../../server/stock";

export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string;followupId:string}>}){return stockMutation(request,"STOCK_FOLLOWUP_UPDATE",async user=>{const {id,followupId}=await params;const body=await readJson(request,65536);return withTransaction(db=>ev.updateFollowup(db,user,id,followupId,body));});}
