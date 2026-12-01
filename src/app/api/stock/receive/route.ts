import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import {receiveStock} from "../../../../../packages/stock/service";
import {readJson} from "../../../../server/http";
import {stockMutation} from "../../../../server/stock";

export async function POST(request:NextRequest){return stockMutation(request,"STOCK_RECEIVE",async user=>{const body=await readJson(request);return withTransaction(db=>receiveStock(db,user,body));},201);}
