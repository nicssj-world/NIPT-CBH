import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../packages/db/connection";
import {destructionNumbers} from "../../../../../packages/destruction/service";
import {protect} from "../../../../server/http";
import {destructionError,noStore} from "../../../../server/destruction";

/** Choices of the LN Halos combo when adding a destruction record: numbers not destroyed yet. */
export async function GET(request:NextRequest){try{const user=await protect(request,"destruction.write",{},"write");
 const r=await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return destructionNumbers(db,user,{q:request.nextUrl.searchParams.get("q")??""});});
 return NextResponse.json(r,{headers:noStore});}catch(e){return destructionError(e);}}
