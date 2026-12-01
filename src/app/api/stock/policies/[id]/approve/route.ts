import {type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import * as ev from "../../../../../../../packages/stock/evaluation";

import {stockMutation} from "../../../../../../server/stock";

export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_POLICY_APPROVE",async user=>{const {id}=await params;return withTransaction(db=>ev.approvePolicy(db,user,id));});}
