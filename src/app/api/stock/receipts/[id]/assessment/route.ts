import {type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import * as rcv from "../../../../../../../packages/stock/receiving";
import {readJson} from "../../../../../../server/http";
import {stockMutation} from "../../../../../../server/stock";

export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_ASSESSMENT_COMPLETE",async user=>{const {id}=await params;const body=await readJson(request,65536);return withTransaction(db=>rcv.completeAssessment(db,user,id,body));});}
