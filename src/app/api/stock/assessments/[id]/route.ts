import {type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import * as rcv from "../../../../../../packages/stock/receiving";
import {readJson} from "../../../../../server/http";
import {stockMutation} from "../../../../../server/stock";

export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_ASSESSMENT_REVISE",async user=>{const {id}=await params;const body=await readJson(request,65536);return withTransaction(db=>rcv.reviseAssessment(db,user,id,body));});}
