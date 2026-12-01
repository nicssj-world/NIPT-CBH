import {notFound,redirect} from "next/navigation";
import {currentUser} from "../../../../../server/http";
import {authorize} from "../../../../../../packages/security/policy";
import {withTransaction} from "../../../../../../packages/db/connection";
import {listVendors} from "../../../../../../packages/stock/service";
import {VendorDetail} from "../../../../../components/stock/vendor-detail";

/** ผู้ขาย / ประเมินผู้ขาย (Owner 2026-12-01, port of Stock-BM /vendors/[id]). */
export default async function StockVendorPage({params}:{params:Promise<{id:string}>}){
 const user=(await currentUser())!;if(!authorize(user,"stock.read",{},"read"))redirect("/");
 const {id}=await params;
 const [vendors,today]=await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return [await listVendors(db,user),(await db.query<{d:string}>("SELECT ((now() AT TIME ZONE 'Asia/Bangkok')::date)::text d")).rows[0].d] as const;});
 const vendor=vendors.find(v=>v.id===id);if(!vendor)notFound();
 return <VendorDetail vendor={JSON.parse(JSON.stringify(vendor))} canWrite={authorize(user,"stock.write",{},"write")} today={today}/>;
}
