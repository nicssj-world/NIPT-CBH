import {type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import * as rcv from "../../../../../../packages/stock/receiving";

import {stockMutation} from "../../../../../server/stock";

export async function DELETE(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_INVOICE_CANCEL",async user=>{const {id}=await params;return withTransaction(db=>rcv.cancelInvoice(db,user,id));});}
