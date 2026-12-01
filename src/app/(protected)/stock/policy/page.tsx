import {redirect} from "next/navigation";
import {currentUser} from "../../../../server/http";
import {authorize} from "../../../../../packages/security/policy";
import {withTransaction} from "../../../../../packages/db/connection";
import {listPolicies} from "../../../../../packages/stock/evaluation";
import {PolicyPanel} from "../../../../components/stock/policy-panel";

/** นโยบายประเมินผู้ขาย (port of Stock-BM /vendors/evaluation-policy). */
export default async function StockPolicyPage(){
 const user=(await currentUser())!;if(!authorize(user,"stock.read",{},"read"))redirect("/");
 const policies=await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return listPolicies(db,user);});
 return <PolicyPanel initial={JSON.parse(JSON.stringify(policies))} canWrite={authorize(user,"stock.write",{},"write")}/>;
}
