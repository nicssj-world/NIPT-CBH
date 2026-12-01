import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import {createCategory} from "../../../../../packages/stock/service";
import {readJson} from "../../../../server/http";
import {stockMutation} from "../../../../server/stock";

export async function POST(request:NextRequest){return stockMutation(request,"STOCK_CATEGORY_CREATE",async user=>{const body=await readJson(request);return withTransaction(db=>createCategory(db,user,body));},201);}
