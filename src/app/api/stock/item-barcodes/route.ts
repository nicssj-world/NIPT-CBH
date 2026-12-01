import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import {linkItemBarcode} from "../../../../../packages/stock/scan";
import {readJson} from "../../../../server/http";
import {stockMutation} from "../../../../server/stock";

/** ผูกบาร์โค้ดผู้ผลิตกับรายการน้ำยา. */
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_ITEM_BARCODE_LINK",async user=>{const body=await readJson(request,65536);return withTransaction(db=>linkItemBarcode(db,user,body));},201);}
