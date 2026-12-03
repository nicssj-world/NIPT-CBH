import type {Queryable} from '../db/connection';
import type {Staff} from '../lab/core';
import {createCategory,createItem,createVendor} from './service';
import {requestSupplierCodes} from './supplier-codes';

// รายการน้ำยาและวัสดุจาก Packing List PKL691202001 / PKL691202002 (บจก. แบงคอกจีโนมิกส์อินโนเวชั่น -> รพ.ชลบุรี, 2026-12-02).
// Owner 2026-12-03: master data only (categories, items, vendor). NO lots, quantities or locations: the stock is received
// through the Receiving page when the boxes arrive and are counted.
// One item per physical box of a kit (Box1/2/3 differ in storage temperature). Item code = the vendor Ref (+ box); a product
// with no Ref gets a code made from its name. Unit is the packing-list unit in Title case. Minimum stock 0 and warning 90 days
// are the defaults (the file does not say). A product whose lot has no expiry date ("-") is tracked by lot only.

export const CATALOG_CATEGORIES=['Reagent','Consumable'] as const;
export const CATALOG_VENDOR={name:'บริษัท แบงคอกจีโนมิกส์อินโนเวชั่น จำกัด (มหาชน)',legalName:'บริษัท แบงคอกจีโนมิกส์อินโนเวชั่น จำกัด (มหาชน) สำนักงานใหญ่',
 address:'3689 ถนนพระรามที่ 4 แขวงพระโขนง เขตคลองเตย กรุงเทพมหานคร 10110',phone:'(02)261-2638-39',note:'นำเข้าจาก Packing List PKL691202001/002 (2026-12-02); เลขผู้เสียภาษีไม่อยู่ในไฟล์'};

export type CatalogItem={itemCode:string;name:string;category:(typeof CATALOG_CATEGORIES)[number];unit:string;ref:string|null;storage:string;trackExpiry:boolean;packingName?:string};
// Product names exactly as the packing list prints them, for the items that have no Ref. They are remembered (approved) as the vendor's Material No.
// so the next packing list matches them without asking. Items with a Ref match by Ref (kit boxes by <Ref>-B<n>, see packing-list.ts).
const PACKING_NAMES:Record<string,string>={"EQUALBIT-DSDNA-HS":"Equalbit 1 x dsDNA HS Assay Kit","FILTER-TIP-250UL":"250 ul Automatic filter tip","DEEP-PLATE-1.3ML":"1.3 mL 96-Well deep plate","SEALING-FILM":"Sealing film","SEALING-FOIL-AXYGEN":"Aluminum Sealing foil (Axygen)","PCR-PLATE-96-HARDSHELL":"Hard-Shell PCR Plates 96-well, thin wall (Full skirt)","P4TI-1000-G":"P4TI-1000/G FramStar Break-A-Way PCR Plate,Green 50es/case"};
const R='Reagent',C='Consumable';
const it=(itemCode:string,name:string,category:CatalogItem['category'],unit:string,ref:string|null,storage:string,trackExpiry=true):CatalogItem=>({itemCode,name,category,unit,ref,storage,trackExpiry,...(ref?{}:{packingName:PACKING_NAMES[itemCode]})});

export const CATALOG_ITEMS:CatalogItem[]=[
 it('EU0100090096-B1','NIFTY Nucleic Acid Extraction Kit Pro Box 1',R,'Box','EU0100090096','10-30°C'),
 it('EU0100090096-B2','NIFTY Nucleic Acid Extraction Kit Pro Box 2',R,'Box','EU0100090096','2-8°C'),
 it('MFG030009-B1','Detection kit for Noninvasive Fetal Trisomy (T21,T18,T13) Test (Cap II) Box 1',R,'Box','MFG030009','Below -18°C'),
 it('MFG030009-B2','Detection kit for Noninvasive Fetal Trisomy (T21,T18,T13) Test (Cap II) Box 2',R,'Box','MFG030009','Below -18°C'),
 it('MFG030009-B3','Detection kit for Noninvasive Fetal Trisomy (T21,T18,T13) Test (Cap II) Box 3',R,'Box','MFG030009','2-8°C'),
 it('1000022469-B1','Universal sequencing Reaction Kit (G50 SM FCL SE50) Box 1',R,'Box','1000022469','2-8°C'),
 it('1000022469-B2','Universal sequencing Reaction Kit (G50 SM FCL SE50) Box 2',R,'Box','1000022469','Below -18°C'),
 it('EQUALBIT-DSDNA-HS','Equalbit 1 x dsDNA HS Assay Kit',R,'Box',null,'2-8°C'),
 it('Q10212','Qubit ssDNA Assay Kit (Reagent)',R,'Box','Q10212','2-8°C',false),
 it('FILTER-TIP-250UL','250 ul Automatic filter tip',C,'Rack',null,'Room temperature'),
 it('DEEP-PLATE-1.3ML','1.3 mL 96-Well deep plate',C,'Plate',null,'Room temperature'),
 it('SEALING-FILM','Sealing film',C,'Piece',null,'Room temperature'),
 it('SEALING-FOIL-AXYGEN','Aluminum Sealing foil (Axygen)',C,'Piece',null,'Room temperature',false),
 it('PCR-05-C','PCR TUBE 0.5ML, THIN WALL FLAT CAP, CLEAR, 1000/BAG',C,'Bag','PCR-05-C','Room temperature'),
 it('PCR-PLATE-96-HARDSHELL','Hard-Shell PCR Plates 96-well, thin wall (Full skirt)',C,'Plate',null,'Room temperature',false),
 it('P4TI-1000-G','P4TI-1000/G FramStar Break-A-Way PCR Plate, Green 50es/case',C,'Plate',null,'Room temperature',false),
 it('408002024','2.0 ml, screw cap tubes, Self-standing, PP, Screwed on, Sterile 50Pcs/Bag, 20Bags/Case',C,'Tube','408002024','Room temperature'),
];

export type CatalogResult={apply:boolean;categories:{created:string[];existing:string[]};vendor:'created'|'existing';items:{created:string[];existing:string[]};aliases:{created:string[];existing:string[]}};

/** Idempotent: whatever already exists (by name / item code) is left exactly as it is. apply=false reads only and reports what would be created. */
export async function importCatalog(db:Queryable,user:Staff,{apply}:{apply:boolean}):Promise<CatalogResult>{
 const out:CatalogResult={apply,categories:{created:[],existing:[]},vendor:'existing',items:{created:[],existing:[]},aliases:{created:[],existing:[]}};
 const catId=new Map<string,string>();
 for(const name of CATALOG_CATEGORIES){
  const f=(await db.query<{id:string}>('SELECT id FROM stock_category WHERE name=$1',[name])).rows[0];
  if(f){catId.set(name,f.id);out.categories.existing.push(name);continue;}
  out.categories.created.push(name);if(apply)catId.set(name,(await createCategory(db,user,{name})).id);
 }
 let vendorId=(await db.query<{id:string}>('SELECT id FROM stock_vendor WHERE lower(btrim(name))=lower($1)',[CATALOG_VENDOR.name])).rows[0]?.id;
 if(!vendorId){out.vendor='created';if(apply)vendorId=(await createVendor(db,user,CATALOG_VENDOR)).id;}
 const have=new Set((await db.query<{item_code:string}>('SELECT item_code FROM stock_item')).rows.map(r=>r.item_code));
 for(const i of CATALOG_ITEMS){
  if(have.has(i.itemCode)){out.items.existing.push(i.itemCode);continue;}
  out.items.created.push(i.itemCode);
  if(apply)await createItem(db,user,{itemCode:i.itemCode,name:i.name,categoryId:catId.get(i.category)!,unit:i.unit,minimumStock:0,expiryWarningDays:90,defaultIssueQty:null,
   storageCondition:i.storage,catalogNo:i.ref,manufacturer:null,trackLot:true,trackExpiry:i.trackExpiry,vendorIds:vendorId?[vendorId]:[]});
 }
 // Remember the printed product name of each Ref-less item as this vendor's Material No. (approved at once, like the Receiving panel does).
 for(const i of CATALOG_ITEMS){
  if(!i.packingName)continue;
  const id=(await db.query<{id:string}>('SELECT id FROM stock_item WHERE item_code=$1',[i.itemCode])).rows[0]?.id;
  const known=vendorId&&id&&(await db.query("SELECT 1 FROM stock_supplier_item_code WHERE vendor_id=$1 AND stock_item_id=$2 AND status='approved' AND code_kind='material'",[vendorId,id])).rows.length>0;
  if(known){out.aliases.existing.push(i.itemCode);continue;}
  out.aliases.created.push(i.itemCode);
  if(apply&&vendorId&&id)await requestSupplierCodes(db,user,{vendorId,stockItemId:id,materialNo:i.packingName,description:i.name});
 }
 return out;
}
