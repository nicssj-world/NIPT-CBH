import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {removeEvidence} from "../../../../../../packages/stock/issue-evidence";
import {stockMutation} from "../../../../../server/stock";

export async function DELETE(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_ISSUE_EVIDENCE_REMOVE",async user=>{const {id}=await params;return withTransaction(db=>removeEvidence(db,user,id));});}
