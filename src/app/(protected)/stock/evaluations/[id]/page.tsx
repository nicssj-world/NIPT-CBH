import {notFound,redirect} from "next/navigation";
import {currentUser} from "../../../../../server/http";
import {authorize} from "../../../../../../packages/security/policy";
import {withTransaction} from "../../../../../../packages/db/connection";
import {getAnnualRevision} from "../../../../../../packages/stock/evaluation";
import {EvaluationEditor} from "../../../../../components/stock/evaluation-editor";

/** รายงานประเมินผู้ขายประจำปี: the draft editor, or the final report as a print page. */
export default async function StockEvaluationPage({params}:{params:Promise<{id:string}>}){
 const user=(await currentUser())!;if(!authorize(user,"stock.read",{},"read"))redirect("/");
 const {id}=await params;
 const rev=await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return getAnnualRevision(db,user,id);}).catch(()=>null);
 if(!rev)notFound();
 return <EvaluationEditor initial={JSON.parse(JSON.stringify(rev))} canWrite={authorize(user,"stock.write",{},"write")}/>;
}
