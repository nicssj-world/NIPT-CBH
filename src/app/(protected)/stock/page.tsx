import {redirect} from "next/navigation";
import {currentUser} from "../../../server/http";
import {authorize} from "../../../../packages/security/policy";
import {withTransaction} from "../../../../packages/db/connection";
import {stockWorkspace} from "../../../../packages/stock/service";
import type {StockWorkspace} from "../../../../packages/stock/rules";
import {StockConsole,type StockView} from "../../../components/stock/stock-console";
import type {MovementMode} from "../../../components/stock/movements-view";

const VIEWS=new Set<StockView>(["inventory","movements","receiving","master","vendors"]);
const MODES=new Set<MovementMode>(["receive","issue","move","adjust","history"]);
const ID=/^[0-9a-f-]{36}$/i;
/** น้ำยาและวัสดุ (Owner 2026-12-01, port of Stock-BM): LAB_STAFF (and APP_ADMIN) work the stock; the auditor reads. */
export default async function StockPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 const user=(await currentUser())!;if(!authorize(user,"stock.read",{},"read"))redirect("/");
 const sp=await searchParams,one=(k:string)=>{const v=sp[k];return typeof v==="string"?v:undefined;};
 const view=VIEWS.has(one("view") as StockView)?one("view") as StockView:"inventory",mode=MODES.has(one("mode") as MovementMode)?one("mode") as MovementMode:"receive";
 const params=Object.fromEntries(["itemId","lotId","locationId"].map(k=>[k,one(k)]).filter(([,v])=>v&&ID.test(v))) as Record<string,string>;
 const data=await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return stockWorkspace(db,user);}).then(x=>JSON.parse(JSON.stringify(x)) as StockWorkspace);
 return <StockConsole initialData={data} canWrite={authorize(user,"stock.write",{},"write")} initialView={view} initialMode={mode} initialParams={params}/>;
}
