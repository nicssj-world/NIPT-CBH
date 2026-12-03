import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {testDatabase,addUser} from '../helpers/database';
import {tx} from '../helpers/lab';
import {importCatalog} from '../../packages/stock/catalog-import';
import {importSupplierBill,buildSupplierBillTemplate} from '../../packages/stock/supplier-codes';
import {parsePackingListSheets} from '../../packages/stock/packing-list';
import {readXlsx} from '../../packages/readygen/xlsx';
import {writeArchive,xmlEscape} from '../../packages/workbook/archive';
import type {Queryable} from '../../packages/db/connection';
import type {Staff} from '../../packages/lab/core';

// Packing List receiving source (Owner 2026-12-03). The workbook below has the layout and the rows of the Bangkok Genomics
// packing lists PKL691202001/002 (one sheet each, Excel serial dates, "-" for a missing Ref / expiry date, a TOTAL row).
type Row=[string,string,string,string,string,string,string,string,string];
const HEAD:Row=['ITEM','CTN NO.','PRODUCT NAME','Ref.','LOT NO.','Exp. Date','SHIPPING CONDITION','QTY','UNIT'];
const L1:Row[]=[
 ['1','1','NIFTY Nucleic Acid Extraction Kit Pro Box  2','EU0100090096','412792603002','46458','2 - 8°C','6','BOX'],
 ['5','','Equalbit 1 x dsDNA HS Assay Kit','-','7E3322M6','46835','2 - 8°C','1','BOX'],
 ['6','','Qubit ssDNA Assay Kit  (Reagent)','Q10212','3300011','-','2 - 8°C','1','BOX'],
 ['2','','Detection kit for Noninvasive Fetal Trisomy (T21,T18,T13 ) Test (Cap II) Box3','MFG030009','430112603001','46445','2 - 8°C','1','BOX'],
 ['2','','Detection kit for Noninvasive Fetal Trisomy (T21,T18,T13 ) Test (Cap II) Box3','MFG030009','43011261003','46607','2 - 8°C','5','BOX'],
 ['','','Universal sequencing Reaction Kit (G50 SM FCL SE50) Box1','1000022469','WLC26011','46435','2 - 8°C','2','BOX'],
 ['3','','Universal sequencing Reaction Kit (G50 SM FCL SE50) Box1','1000022469','WDC26002','46561','2 - 8°C','10','BOX'],
 ['2','2','Detection kit for Noninvasive Fetal Trisomy (T21,T18,T13 ) Test (Cap II) Box1','MFG030009','430112603001','46445','Below -18°C','1','BOX'],
 ['1','3','NIFTY Nucleic Acid Extraction Kit Pro Box  1','EU0100090096','412792603002','46458','10 - 30°C','6','BOX'],
];
const L2:Row[]=[
 ['1','1','250 ul Automatic filter tip','-','CRL20260401030','47208','RT','50','RACK'],
 ['1','2','250 ul Automatic filter tip','-','CRL20260401030','47208','','50','RACK'],
 ['1','2','1.3 mL 96-Well deep plate','-','R260118-07','46769','','80','PLATE'],
 ['1','4','Aluminum Sealing foil (Axygen)','-','20250174','-','','40','PIECE'],
 ['1','7','PCR TUBE 0.5ML,THIN WALL FLAT CAP, CLEAR,1000/BAG',' PCR-05-C','11024817','46496','','1','Bag'],
 ['1','8','Hard-Shell PCR Plates 96-well, thin wall (Full skirt)','-','64692021','-','RT','50','PLATE'],
 ['1','10','2.0 ml, screw cap tubes, Self-standding, PP, Screwed on, Sterile 50Pcs/Bag, 20Bags/Case','408002024','250801C0204','47727','','300','TUBE'],
];
const NS='http://schemas.openxmlformats.org/spreadsheetml/2006/main',REL='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
function sheetXml(no:string,date:string,rows:Row[],total=true){
 const cell=(r:number,c:number,v:string,num=false)=>v===''?'':num?`<c r="${String.fromCharCode(64+c)}${r}"><v>${v}</v></c>`:`<c r="${String.fromCharCode(64+c)}${r}" t="inlineStr"><is><t>${xmlEscape(v)}</t></is></c>`;
 const out:string[]=[];
 out.push(`<row r="1">${cell(1,1,'PACKING LIST')}</row>`,`<row r="3">${cell(3,1,'VENDER :')}${cell(3,3,'ผู้ขายตัวอย่าง')}${cell(3,8,'Date :')}${cell(3,9,date,true)}</row>`,
  `<row r="4">${cell(4,1,'ADDRESS:')}${cell(4,3,'ที่อยู่ตัวอย่าง')}${cell(4,8,'No. :')}${cell(4,9,no)}</row>`,`<row r="7">${cell(7,1,'CUSTOMER')}</row>`);
 out.push(`<row r="13">${HEAD.map((v,i)=>cell(13,i+1,v)).join('')}</row>`);
 rows.forEach((r,i)=>out.push(`<row r="${14+i}">${r.map((v,c)=>cell(14+i,c+1,v,c===7)).join('')}</row>`));
 if(total)out.push(`<row r="${15+rows.length}">${cell(15+rows.length,1,'TOTAL')}${cell(15+rows.length,8,'771',true)}${cell(15+rows.length,9,'SET')}</row>`);
 return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${NS}"><sheetData>${out.join('')}</sheetData></worksheet>`;
}
function workbook(sheets:{name:string;xml:string}[]){
 const ct='application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
 return writeArchive(new Map(Object.entries({
  '[Content_Types].xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="${ct}"/>`).join('')}</Types>`,
  '_rels/.rels':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  'xl/workbook.xml':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${sheets.map((s,i)=>`<sheet name="${xmlEscape(s.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`,
  'xl/_rels/workbook.xml.rels':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_,i)=>`<Relationship Id="rId${i+1}" Type="${REL}/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}</Relationships>`,
  ...Object.fromEntries(sheets.map((s,i)=>[`xl/worksheets/sheet${i+1}.xml`,s.xml])),
 }).map(([k,v])=>[k,Buffer.from(v)])));
}
const both=()=>workbook([{name:'PKL-A',xml:sheetXml('PKL000000001','46358',L1)},{name:'PKL-B',xml:sheetXml('PKL000000002','46358',L2)}]);
const parse=(sheets:{name:string;xml:string}[])=>parsePackingListSheets(readXlsx(workbook(sheets)));

let db:PGlite,admin:Staff;
const q=()=>db as unknown as Queryable;
beforeAll(async()=>{db=await testDatabase();admin=await addUser(db,'APP_ADMIN','synthetic.packing.admin') as Staff;},120_000);
afterAll(async()=>{await db.close();});

describe('packing list parsing',()=>{
 it('is not a packing list for a Bill workbook',()=>{expect(parsePackingListSheets(readXlsx(buildSupplierBillTemplate()))).toBeNull();});
 it('reads both sheets into one bill: numbers joined, ISO dates, "-" Ref/expiry empty, kit boxes coded <Ref>-B<n>, TOTAL row skipped',()=>{
  const r=parsePackingListSheets(readXlsx(both()));expect(r?.ok).toBe(true);if(!r?.ok)return;
  expect(r.bill.invoiceNumber).toBe('PKL000000001 / PKL000000002');expect(r.bill.invoiceDate).toBe('2026-12-02');expect(r.bill.rows).toHaveLength(L1.length+L2.length);
  const by=(lot:string)=>r.bill.rows.find(x=>x.lot===lot)!;
  expect(by('412792603002')).toMatchObject({rdthCode:'EU0100090096-B2',expiry:'2027-03-12',quantity:6}); // first NIFTY row = Box  2 (double space)
  expect(by('43011261003')).toMatchObject({rdthCode:'MFG030009-B3',expiry:'2027-08-08',quantity:5});
  expect(by('3300011')).toMatchObject({rdthCode:'Q10212',expiry:''});
  expect(by('7E3322M6')).toMatchObject({rdthCode:'',materialNo:'Equalbit 1 x dsDNA HS Assay Kit'});
  expect(by('11024817').rdthCode).toBe('PCR-05-C');expect(by('20250174').expiry).toBe('');
 });
 it('refuses bad rows with the sheet and row',()=>{
  const bad=(i:number,v:string)=>{const rows=L1.map(r=>[...r] as Row);rows[1][i]=v;return parse([{name:'X',xml:sheetXml('PKL1','46358',rows)}]);};
  expect(bad(7,'1.5')).toMatchObject({ok:false,message:expect.stringContaining('แถว 15')});
  expect(bad(4,'-')).toMatchObject({ok:false,message:expect.stringContaining('LOT')});
  expect(bad(5,'soon')).toMatchObject({ok:false,message:expect.stringContaining('วันหมดอายุ')});
  expect(parse([{name:'A',xml:sheetXml('PKL1','46358',L1)},{name:'B',xml:sheetXml('PKL2','46359',L2)}])).toMatchObject({ok:false,message:expect.stringContaining('หนึ่งวันที่')});
 });
});

describe('packing list import through the Bill flow',()=>{
 it('matches every LOT to the catalog once the catalog is loaded (Ref, kit box code, remembered name) and writes nothing',async()=>{
  await tx(q(),t=>importCatalog(t,admin,{apply:true}));
  const vendor=(await db.query<{id:string}>('SELECT id FROM stock_vendor')).rows[0].id;
  const before=Number((await db.query<{n:number}>('SELECT count(*)::int n FROM stock_lot')).rows[0].n);
  const r=await tx(q(),t=>importSupplierBill(t,admin,{vendorId:vendor,fileName:'packing.xlsx',bytes:both()}));
  expect(r.invoiceNumber).toBe('PKL000000001 / PKL000000002');expect(r.rowCount).toBe(L1.length+L2.length);
  const missing=r.lots.filter(l=>l.match.status!=='matched');expect(missing.map(l=>l.description)).toEqual([]);
  const itemOf=async(lot:string)=>(await db.query<{item_code:string}>('SELECT item_code FROM stock_item WHERE id=$1',[(r.lots.find(l=>l.lot===lot)!.match as {itemId:string}).itemId])).rows[0].item_code;
  expect(await itemOf('412792603002')).toMatch(/^EU0100090096-B[12]$/);expect(await itemOf('43011261003')).toBe('MFG030009-B3');expect(await itemOf('20250174')).toBe('SEALING-FOIL-AXYGEN');
  expect(await itemOf('64692021')).toBe('PCR-PLATE-96-HARDSHELL');expect(await itemOf('250801C0204')).toBe('408002024');
  // the same LOT on two rows (filter tips) is one checklist entry with the summed quantity
  expect(r.lots.find(l=>l.lot==='CRL20260401030')).toMatchObject({quantity:100,excelRows:[14,15]});
  expect(Number((await db.query<{n:number}>('SELECT count(*)::int n FROM stock_lot')).rows[0].n)).toBe(before);
 });
 it('catalog import remembers the names once and a second run adds nothing', async()=>{
  const again=await tx(q(),t=>importCatalog(t,admin,{apply:true}));
  expect(again.aliases.created).toEqual([]);expect(again.aliases.existing).toHaveLength(7);
 });
});
