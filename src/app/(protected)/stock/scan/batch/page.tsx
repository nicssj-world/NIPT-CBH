import {redirect} from "next/navigation";
import {currentUser} from "../../../../../server/http";
import {authorize} from "../../../../../../packages/security/policy";
import {BatchIssue} from "../../../../../components/stock/batch-issue";

/** ตัดหลายรายการ (port of Stock-BM /issue/batch). */
export default async function StockBatchIssuePage(){
 const user=(await currentUser())!;if(!authorize(user,"stock.write",{},"write"))redirect("/stock");
 return <BatchIssue/>;
}
