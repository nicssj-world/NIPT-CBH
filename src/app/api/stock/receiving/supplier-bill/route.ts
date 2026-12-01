import type {NextRequest} from "next/server";
import {withTransaction} from "../../../../../../packages/db/connection";
import {LabError} from "../../../../../../packages/lab/core";
import {importSupplierBill} from "../../../../../../packages/stock/supplier-codes";
import {SUPPLIER_BILL_MAX_BYTES} from "../../../../../../packages/stock/supplier-bill";
import {stockMutation} from "../../../../../server/stock";

/** BM /api/receiving/import/supplier-bill: parses a supplier Bill (.xlsx) and matches each LOT to the items. Read-only — it creates
 *  no receipt and writes no stock; the page turns the result into a per-LOT checklist that goes through the normal draft -> confirm. */
export async function POST(request:NextRequest){return stockMutation(request,"STOCK_SUPPLIER_BILL_IMPORT",async user=>{
 if(Number(request.headers.get("content-length")??0)>SUPPLIER_BILL_MAX_BYTES+64*1024)throw new LabError("STOCK_BILL_INVALID",400,{message:"กรุณาเลือกไฟล์ Excel (.xlsx) ขนาดไม่เกิน 2 MB"});
 const form=await request.formData().catch(()=>null);
 const file=form?.get("file"),vendorId=String(form?.get("vendorId")??"");
 if(!(file instanceof File))throw new LabError("STOCK_BILL_INVALID",400,{message:"กรุณาเลือกไฟล์ Excel (.xlsx) ขนาดไม่เกิน 2 MB"});
 const bytes=Buffer.from(await file.arrayBuffer());
 return withTransaction(db=>importSupplierBill(db,user,{vendorId,fileName:file.name,bytes}));
});}
