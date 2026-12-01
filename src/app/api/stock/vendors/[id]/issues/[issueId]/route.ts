import {type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../../packages/db/connection";
import * as rcv from "../../../../../../../../packages/stock/receiving";
import {readJson} from "../../../../../../../server/http";
import {stockMutation} from "../../../../../../../server/stock";

export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string;issueId:string}>}){return stockMutation(request,"STOCK_VENDOR_ISSUE_UPDATE",async user=>{const {id,issueId}=await params;const body=await readJson(request,65536);return withTransaction(db=>rcv.updateVendorIssue(db,user,id,issueId,body));});}
