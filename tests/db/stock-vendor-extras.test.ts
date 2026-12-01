import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {randomUUID} from 'node:crypto';
import {testDatabase} from '../helpers/database';
import {tx,labUsers} from '../helpers/lab';
import {photoRoots,syntheticJpeg} from '../helpers/photos';
import * as stock from '../../packages/stock/service';
import * as rcv from '../../packages/stock/receiving';
import * as ev from '../../packages/stock/evaluation';
import * as evidence from '../../packages/stock/issue-evidence';
import {buildVendorPerformanceCsv} from '../../packages/stock/csv';
import {fiscalYearBE} from '../../packages/stock/vendor-vocab';
import {uploadRoot} from '../../packages/run-photos/service';
import {putPhoto,getPhoto} from '../../packages/run-photos/store';
import type {Queryable} from '../../packages/db/connection';
import type {Staff} from '../../packages/lab/core';

// The three Stock-BM vendor pieces added before committing S2 (Owner 2026-12-01): issue evidence files, the 5-year trend, the performance CSV.
let db:PGlite,u:Awaited<ReturnType<typeof labUsers>>,roots:Awaited<ReturnType<typeof photoRoots>>,today='';
const q=()=>db as unknown as Queryable;
const run=<T>(fn:(t:Queryable)=>Promise<T>)=>tx(q(),fn);
const staff=()=>u.staff as Staff;
const code=async(p:Promise<unknown>)=>p.then(()=>'OK',(e:{name?:string;code?:string;message?:string})=>e.name==='ZodError'?'VALIDATION':e.code&&/^[A-Z][A-Z_]+$/.test(e.code)?e.code:e.message);
beforeAll(async()=>{db=await testDatabase();u=await labUsers(db);roots=await photoRoots();
 today=(await db.query<{d:string}>("SELECT ((now() AT TIME ZONE 'Asia/Bangkok')::date)::text d")).rows[0].d;},120_000);
afterAll(async()=>{await db.close();await roots.close();});

async function upload(user:Staff,issueId:string,bytes:Buffer,name:string){
 const prepared=evidence.prepareEvidence({issueId,idempotencyKey:randomUUID().replaceAll('-','')},{name,bytes});
 const root=await run(t=>uploadRoot(t));const stored=await putPhoto(root.root_path,prepared.bytes);
 return run(t=>evidence.recordEvidence(t,user,prepared,{root,sha256:stored.hash}));
}

describe('vendor issue evidence, trend and CSV',()=>{
 it('evidence: images or PDF while the issue is open; removable; listed with the issue; served to readers',async()=>{
  const v=await run(t=>stock.createVendor(t,staff(),{name:'SYNTHETIC evidence vendor'}));
  const issue=await run(t=>rcv.openVendorIssue(t,staff(),v.id,{issueType:'complaint',description:'ส่งช้า'}));
  const pdf=Buffer.from('%PDF-1.4\n% SYNTHETIC evidence\n%%EOF\n');
  const a=await upload(staff(),issue.issueId,pdf,'ใบแจ้ง ผู้ขาย.pdf');
  const b=await upload(staff(),issue.issueId,syntheticJpeg(800,600,512),'photo.jpg');
  expect(await code(upload(staff(),issue.issueId,Buffer.from('plain text'),'x.txt'))).toBe('STOCK_EVIDENCE_TYPE');
  expect(await code(upload(u.auditor as Staff,issue.issueId,pdf,'x.pdf'))).toBe('FORBIDDEN');
  let issues=await run(t=>rcv.listVendorIssues(t,u.auditor as Staff,v.id));
  expect(issues[0].evidence.map(e=>[e.mediaType,e.originalName])).toEqual([['application/pdf','ใบแจ้ง ผู้ขาย.pdf'],['image/jpeg','photo.jpg']]);
  const served=await run(t=>evidence.evidenceForServing(t,u.auditor as Staff,a.evidenceId));
  expect((await getPhoto(served.rootPath,served.hash)).equals(pdf)).toBe(true);
  await run(t=>evidence.removeEvidence(t,staff(),b.evidenceId));
  expect(await code(run(t=>evidence.evidenceForServing(t,staff(),b.evidenceId)))).toBe('NOT_FOUND');
  // a resolved issue takes no new evidence (BM assertVendorIssueAttachmentAllowed); removing still works
  await run(t=>rcv.updateVendorIssue(t,staff(),v.id,issue.issueId,{action:'resolve',resolutionAction:'vendor_warned',note:'แจ้งแล้ว'}));
  expect(await code(upload(staff(),issue.issueId,pdf,'late.pdf'))).toBe('STOCK_EVIDENCE_ISSUE_CLOSED');
  await run(t=>evidence.removeEvidence(t,staff(),a.evidenceId));
  issues=await run(t=>rcv.listVendorIssues(t,staff(),v.id));
  expect(issues[0].evidence).toEqual([]);
  expect((await db.query("SELECT count(*)::int n FROM stock_vendor_issue_evidence WHERE issue_id=$1",[issue.issueId])).rows[0]).toEqual({n:2});
 });

 it('trend: five fiscal years ending at the chosen one; CSV: the criteria, coverage and issues of that year',async()=>{
  const v=await run(t=>stock.createVendor(t,staff(),{name:'SYNTHETIC trend vendor'}));
  const cat=await run(t=>stock.createCategory(t,staff(),{name:'SYN trend'}));
  const loc=await run(t=>stock.createLocation(t,staff(),{code:'TR-1',name:'ตู้'}));
  const item=await run(t=>stock.createItem(t,staff(),{itemCode:'TR-KIT',name:'kit, "A"',categoryId:cat.id,unit:'kit',minimumStock:0,expiryWarningDays:90,trackLot:true,trackExpiry:false}));
  const r=await run(t=>rcv.createReceiptDraft(t,staff(),{vendorId:v.id,lines:[{stockItemId:item.id,lotNumber:'L1',locationId:loc.id,receivedQty:2}]}));
  await run(t=>rcv.confirmReceipt(t,staff(),r.receiptId));
  await run(t=>rcv.openVendorIssue(t,staff(),v.id,{issueType:'other',description:'=SUM(1)'}));
  const fy=fiscalYearBE(today);
  const trend=await run(t=>ev.vendorTrend(t,u.auditor as Staff,v.id,fy));
  expect(trend.map(p=>p.fiscalYear)).toEqual([fy-4,fy-3,fy-2,fy-1,fy]);
  expect(trend.at(-1)).toEqual({fiscalYear:fy,receipts:1,issues:1,officialScore:null,officialResult:null});
  expect(trend.slice(0,4).every(p=>p.receipts===0&&p.issues===0)).toBe(true);
  const csv=buildVendorPerformanceCsv(await run(t=>ev.vendorPerformance(t,staff(),v.id,fy)),await run(t=>rcv.listVendorIssues(t,staff(),v.id)));
  expect(csv.charCodeAt(0)).toBe(0xfeff);
  expect(csv).toContain(`${fy},การส่งมอบ / ความครบถ้วน,0,N/A,N/A`);
  expect(csv).toContain('ตัวเลขนี้เป็นข้อมูลสด ไม่ใช่คะแนนอย่างเป็นทางการ');
  expect(csv).toContain(`'=SUM(1)`);
 });
});
