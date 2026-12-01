import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {updateCategory,deleteCategory} from "../../../../../../packages/stock/service";
import {readJson} from "../../../../../server/http";
import {stockMutation} from "../../../../../server/stock";

type Ctx={params:Promise<{id:string}>};
export async function PATCH(request:NextRequest,{params}:Ctx){return stockMutation(request,"STOCK_CATEGORY_UPDATE",async user=>{const {id}=await params,body=await readJson(request);return withTransaction(db=>updateCategory(db,user,id,body));});}
export async function DELETE(request:NextRequest,{params}:Ctx){return stockMutation(request,"STOCK_CATEGORY_DELETE",async user=>{const {id}=await params;return withTransaction(db=>deleteCategory(db,user,id));});}
