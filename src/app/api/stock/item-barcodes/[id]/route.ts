import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {unlinkItemBarcode} from "../../../../../../packages/stock/scan";
import {stockMutation} from "../../../../../server/stock";

export async function DELETE(request:NextRequest,{params}:{params:Promise<{id:string}>}){return stockMutation(request,"STOCK_ITEM_BARCODE_UNLINK",async user=>{const {id}=await params;return withTransaction(db=>unlinkItemBarcode(db,user,id));});}
