import {redirect} from "next/navigation";
import {currentUser} from "../../../../server/http";
import {authorize} from "../../../../../packages/security/policy";
import {withTransaction} from "../../../../../packages/db/connection";
import {ScanView} from "../../../../components/stock/scan-view";

/** สแกน / Scan (Owner 2026-12-01, port of Stock-BM /scan): the manufacturer's barcode on the box, by camera or USB scanner. */
export default async function StockScanPage(){
 const user=(await currentUser())!;if(!authorize(user,"stock.read",{},"read"))redirect("/");
 const items=await withTransaction(async db=>{await db.query("SET TRANSACTION READ ONLY");return (await db.query<{id:string;item_code:string;name:string}>("SELECT id,item_code,name FROM stock_item WHERE is_active ORDER BY item_code")).rows;});
 return <ScanView items={items.map(i=>({id:i.id,itemCode:i.item_code,name:i.name}))} canWrite={authorize(user,"stock.write",{},"write")}/>;
}
