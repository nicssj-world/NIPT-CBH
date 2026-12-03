import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../packages/db/connection";
import {createDestruction,cancelDestruction,destructionList} from "../../../../packages/destruction/service";
import {protect,readJson} from "../../../server/http";
import {destructionError,noStore} from "../../../server/destruction";

/** บันทึกการทำลาย: the register ("?q=" an LN Halos, "?page="). */
export async function GET(request:NextRequest){try{const user=await protect(request,"destruction.read");const p=request.nextUrl.searchParams;
 const r=await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return destructionList(db,user,{q:p.get("q")??"",page:p.get("page")??1});});
 return NextResponse.json(r,{headers:noStore});}catch(e){return destructionError(e);}}

/** action "create" adds a record; action "cancel" cancels one with a reason. */
export async function POST(request:NextRequest){try{const user=await protect(request,"destruction.write",{},"write");const {action,...data}=await readJson(request,16384);
 if(action!=="create"&&action!=="cancel")throw new Error("INVALID_REQUEST");
 const r=await withTransaction(db=>action==="create"?createDestruction(db,user,data):cancelDestruction(db,user,data));
 return NextResponse.json(r,{status:action==="create"?201:200,headers:noStore});}catch(e){return destructionError(e);}}
