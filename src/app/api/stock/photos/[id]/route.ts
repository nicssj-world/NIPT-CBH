import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {setPrimaryStockPhoto,removeStockPhoto} from "../../../../../../packages/stock/photos";
import {stockMutation} from "../../../../../server/stock";

type Ctx={params:Promise<{id:string}>};
/** Makes the photo the item's main photo (item photos only). */
export async function PATCH(request:NextRequest,{params}:Ctx){return stockMutation(request,"STOCK_PHOTO_PRIMARY",async user=>{const {id}=await params;return withTransaction(db=>setPrimaryStockPhoto(db,user,id));});}
/** Takes the photo off its item / location; the record stays. */
export async function DELETE(request:NextRequest,{params}:Ctx){return stockMutation(request,"STOCK_PHOTO_REMOVE",async user=>{const {id}=await params;return withTransaction(db=>removeStockPhoto(db,user,id));});}
