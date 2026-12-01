import {redirect} from "next/navigation";
import {currentUser} from "../../../../server/http";
import {authorize} from "../../../../../packages/security/policy";
import {SignatureSettings} from "../../../../components/stock/signature-settings";

/** ตำแหน่งและลายเซ็นของฉัน (port of Stock-BM /vendors/my-signature): for people who may sign vendor evaluation reports. */
export default async function StockSignaturePage(){
 const user=(await currentUser())!;if(!authorize(user,"stock.write",{},"write"))redirect("/stock");
 return <SignatureSettings userId={user.id}/>;
}
