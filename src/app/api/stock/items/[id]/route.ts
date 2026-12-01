import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {updateItem,deleteItem} from "../../../../../../packages/stock/service";
import {readJson} from "../../../../../server/http";
import {stockMutation} from "../../../../../server/stock";

type Ctx={params:Promise<{id:string}>};
export async function PATCH(request:NextRequest,{params}:Ctx){return stockMutation(request,"STOCK_ITEM_UPDATE",async user=>{const {id}=await params,body=await readJson(request);return withTransaction(db=>updateItem(db,user,id,body));});}
export async function DELETE(request:NextRequest,{params}:Ctx){return stockMutation(request,"STOCK_ITEM_DELETE",async user=>{const {id}=await params;return withTransaction(db=>deleteItem(db,user,id));});}
