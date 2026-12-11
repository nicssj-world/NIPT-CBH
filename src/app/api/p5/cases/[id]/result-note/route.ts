import {NextResponse,type NextRequest} from "next/server";
import {withTransaction} from "../../../../../../../packages/db/connection";
import {saveResultNote} from "../../../../../../../packages/results/result-note";
import {readJson} from "../../../../../../server/http";
import {p5Mutation,noStore} from "../../../../../../server/p5";
/** หมายเหตุผลตรวจ (Owner 2026-12-11): the Lab saves, edits or (with empty text) removes the note of an issued result's round. */
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){return p5Mutation(request,"P5_RESULT_NOTE",async user=>{
 const {id}=await params,body=await readJson(request,16384) as Record<string,unknown>;
 return NextResponse.json(await withTransaction(db=>saveResultNote(db,user,{...body,caseId:id})),{headers:noStore});
});}
