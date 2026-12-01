import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import * as ev from "../../../../../packages/stock/evaluation";
import {protect,readJson} from "../../../../server/http";
import {stockError,stockMutation,noStore} from "../../../../server/stock";

// ตำแหน่งและลายเซ็น: ?me=1 = one's own record (with the signature image); otherwise the stock users with their position.
export async function GET(request:NextRequest){try{const user=await protect(request,"stock.write",{},"write");const me=request.nextUrl.searchParams.get("me")==="1";
 return NextResponse.json(await withTransaction<unknown>(db=>me?ev.mySigner(db,user):ev.listSigners(db,user)),{headers:noStore});}catch(e){return stockError(e);}}
/** {userId, position} sets a position; {png} saves one's own signature. */
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_SIGNER_SAVE",async user=>{const body=await readJson(request,450000);
 return withTransaction<unknown>(db=>"png" in body?ev.saveSignature(db,user,body):ev.setPosition(db,user,body));});}
export async function DELETE(request:NextRequest){return stockMutation(request,"STOCK_SIGNATURE_CLEAR",async user=>withTransaction(db=>ev.clearSignature(db,user)));}
