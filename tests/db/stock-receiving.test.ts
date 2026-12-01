import {describe,it,expect,beforeAll,afterAll} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {testDatabase,addUser} from '../helpers/database';
import {tx,labUsers} from '../helpers/lab';
import {PNG_1x1} from '../helpers/photos';
import * as stock from '../../packages/stock/service';
import * as rcv from '../../packages/stock/receiving';
import * as ev from '../../packages/stock/evaluation';
import {addCalendarMonths,fiscalYearBE,torExpiryCompliance,remainingShelfLife} from '../../packages/stock/vendor-vocab';
import type {Queryable} from '../../packages/db/connection';
import type {Staff} from '../../packages/lab/core';

// รับของแบบ Invoice + ประเมินผู้ขาย (Owner 2026-12-01, round S2): Stock-BM's receiving and LABCBH vendor-evaluation rules on the real migrations.
let db:PGlite,u:Awaited<ReturnType<typeof labUsers>>,admin:Staff;
const q=()=>db as unknown as Queryable;
const run=<T>(fn:(t:Queryable)=>Promise<T>)=>tx(q(),fn);
const code=async(p:Promise<unknown>)=>p.then(()=>'OK',(e:{name?:string;code?:string;message?:string})=>e.name==='ZodError'?'VALIDATION':e.code&&/^[A-Z][A-Z_]+$/.test(e.code)?e.code:(e.message??'').match(/[A-Z][A-Z0-9_]{3,}/)?.[0]??e.message);
const staff=()=>u.staff as Staff;
let today='';
const plus=(months:number,days=0)=>{const d=new Date(`${addCalendarMonths(today,months)}T00:00:00Z`);d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
const PNG='data:image/png;base64,'+PNG_1x1.toString('base64');

beforeAll(async()=>{db=await testDatabase();u=await labUsers(db);admin=await addUser(db,'APP_ADMIN','synthetic.stock.s2.admin') as Staff;
 today=(await db.query<{d:string}>("SELECT ((now() AT TIME ZONE 'Asia/Bangkok')::date)::text d")).rows[0].d;},120_000);
afterAll(async()=>{await db.close();});

describe('TOR rule (BM lib/bm/shelf-life)',()=>{
 it('the expiry must be later than the receipt date plus 6 calendar months; the database agrees',async()=>{
  expect(torExpiryCompliance('2026-07-31','2026-01-31')).toBe('not_compliant');
  expect(torExpiryCompliance('2026-08-01','2026-01-31')).toBe('compliant');
  expect(addCalendarMonths('2026-08-31',6)).toBe('2027-02-28');
  expect(torExpiryCompliance(null,'2026-01-31')).toBe('not_applicable');
  expect(remainingShelfLife('2026-02-10','2026-01-31')).toBe(10);
  expect(fiscalYearBE('2026-09-30')).toBe(2569);expect(fiscalYearBE('2026-10-01')).toBe(2570);
  for(const [e,r] of [['2027-02-28','2026-08-31'],['2027-03-01','2026-08-31'],['2026-07-31','2026-01-31']] as const)
   expect((await db.query<{c:string}>('SELECT stock_tor_expiry_compliance($1,$2,6) c',[e,r])).rows[0].c).toBe(torExpiryCompliance(e,r));
 });
});

describe('receiving, assessment, vendor issues and the annual evaluation',()=>{
 it('runs the whole BM flow',async()=>{
  const cat=await run(t=>stock.createCategory(t,staff(),{name:'SYNTHETIC S2'}));
  const loc=await run(t=>stock.createLocation(t,staff(),{code:'S2-F4',name:'ตู้เย็น S2'}));
  const vendor=await run(t=>stock.createVendor(t,staff(),{name:'SYNTHETIC Vendor S2'}));
  const kit=await run(t=>stock.createItem(t,staff(),{itemCode:'S2-KIT',name:'SYNTHETIC kit',categoryId:cat.id,unit:'kit',minimumStock:0,expiryWarningDays:90,trackLot:true,trackExpiry:true,vendorIds:[vendor.id]}));
  const tips=await run(t=>stock.createItem(t,staff(),{itemCode:'S2-TIP',name:'SYNTHETIC tips',categoryId:cat.id,unit:'box',minimumStock:0,expiryWarningDays:90,trackLot:true,trackExpiry:true}));

  // Invoice with two lines
  const inv=await run(t=>rcv.createInvoice(t,staff(),{vendorId:vendor.id,invoiceNo:'INV-S2-1',invoiceDate:today,lines:[{stockItemId:kit.id,descriptionText:'kit',expectedQty:5},{stockItemId:tips.id,descriptionText:'tips',expectedQty:3}]}));
  expect(await code(run(t=>rcv.createInvoice(t,staff(),{vendorId:vendor.id,invoiceNo:'INV-S2-1',lines:[{expectedQty:1}]})))).toBe('STOCK_INVOICE_NO_TAKEN');
  let ws=await run(t=>rcv.receivingWorkspace(t,staff()));
  const invoice=ws.invoices.find(i=>i.id===inv.invoiceId)!;
  const [l1,l2]=invoice.lines;
  expect(invoice).toMatchObject({status:'open',invoiceNo:'INV-S2-1'});

  // A line failing TOR needs a reason; an item that does not match the invoice line is refused
  const base={vendorId:vendor.id,invoiceId:inv.invoiceId,receiptNo:'RCV-S2-1'};
  const good={invoiceLineId:l1.id,stockItemId:kit.id,lotNumber:'K1',expiryDate:plus(12),locationId:loc.id,receivedQty:5};
  const short={invoiceLineId:l2.id,stockItemId:tips.id,lotNumber:'T1',expiryDate:plus(2),locationId:loc.id,receivedQty:1};
  expect(await code(run(t=>rcv.createReceiptDraft(t,staff(),{...base,lines:[good,short]})))).toBe('STOCK_TOR_REASON_REQUIRED');
  expect(await code(run(t=>rcv.createReceiptDraft(t,staff(),{...base,lines:[{...good,stockItemId:tips.id}]})))).toBe('STOCK_RECEIPT_INVOICE_ITEM');
  expect(await code(run(t=>rcv.createReceiptDraft(t,staff(),{...base,lines:[{...short,acceptanceReasonCode:'other'}]})))).toBe('STOCK_TOR_REASON_REQUIRED');
  const draft=await run(t=>rcv.createReceiptDraft(t,staff(),{...base,lines:[good,{...short,acceptanceReasonCode:'urgent_need'}]}));
  ws=await run(t=>rcv.receivingWorkspace(t,staff()));
  const d=ws.receipts.find(r=>r.id===draft.receiptId)!;
  expect(d.status).toBe('draft');
  expect(d.receivedDate).toBe(today);expect(d.lines[0].expiryDate).toBe(plus(12));expect(invoice.invoiceDate).toBe(today);
  expect(d.lines.map(l=>[l.torExpiryCompliance,l.receiptDecision,l.expectedQty])).toEqual([['compliant','accepted',5],['not_compliant','accepted_with_justification',3]]);

  // The web role cannot confirm a receipt or close an invoice directly
  expect(await code(db.query("UPDATE stock_receipt SET status='confirmed' WHERE id=$1",[draft.receiptId]))).toBe('STOCK_RECEIPT_NOT_DRAFT');
  expect(await code(db.query("UPDATE stock_receipt_line SET accepted_by=$2 WHERE receipt_id=$1",[draft.receiptId,u.staff.id]))).toBe('STOCK_RECEIPT_NOT_DRAFT');
  expect(await code(db.query("UPDATE stock_invoice SET status='closed' WHERE id=$1",[inv.invoiceId]))).toBe('STOCK_INVOICE_CLOSE_BY_RECEIPT');
  expect(await code(db.query("UPDATE stock_invoice_line SET closure_state='complete' WHERE id=$1",[l1.id]))).toBe('STOCK_INVOICE_CLOSE_BY_RECEIPT');
  expect(await code(run(t=>rcv.confirmReceipt(t,u.auditor as Staff,draft.receiptId)))).toBe('FORBIDDEN');

  // Confirm: one receive movement, event number RC-{FY}-0001, a pending assessment, a TOR issue; line 1 complete, invoice still open
  const fy=fiscalYearBE(today);
  const conf=await run(t=>rcv.confirmReceipt(t,staff(),draft.receiptId));
  expect(conf.eventNumber).toBe(`RC-${fy}-0001`);
  expect(await code(run(t=>rcv.confirmReceipt(t,staff(),draft.receiptId)))).toBe('STOCK_RECEIPT_NOT_DRAFT');
  const items=(await run(t=>stock.stockWorkspace(t,staff()))).items;
  expect(items.find(i=>i.id===kit.id)!.totalOnHand).toBe(5);expect(items.find(i=>i.id===tips.id)!.lots[0]).toMatchObject({lotNumber:'T1',totalOnHand:1});
  ws=await run(t=>rcv.receivingWorkspace(t,staff()));
  expect(ws.invoices.find(i=>i.id===inv.invoiceId)!).toMatchObject({status:'open'});
  expect(ws.invoices.find(i=>i.id===inv.invoiceId)!.lines.map(l=>[l.closureState,l.receivedQty])).toEqual([['complete',5],['open',1]]);
  const receipt=ws.receipts.find(r=>r.id===draft.receiptId)!;
  expect(receipt.assessment).toMatchObject({status:'pending'});
  expect(receipt.lines[1].remainingShelfLifeDays).toBe(remainingShelfLife(plus(2),today));
  let issues=await run(t=>rcv.listVendorIssues(t,staff(),vendor.id));
  expect(issues.map(i=>[i.issueType,i.sourceKind,i.status])).toEqual([['expiry_non_compliant','receipt_line','open']]);
  expect((await db.query("SELECT count(*)::int n FROM stock_audit_log WHERE action='receiving.expiry.exception'")).rows[0]).toEqual({n:1});

  // A second draft for the open invoice blocks closing short until it is cancelled
  const d2=await run(t=>rcv.createReceiptDraft(t,staff(),{vendorId:vendor.id,invoiceId:inv.invoiceId,lines:[{invoiceLineId:l2.id,stockItemId:tips.id,lotNumber:'T2',expiryDate:plus(12),locationId:loc.id,receivedQty:1}]}));
  expect(await code(run(t=>rcv.closeInvoiceShort(t,staff(),inv.invoiceId,{reason:'ผู้ขายแจ้งของหมด'})))).toBe('STOCK_INVOICE_HAS_DRAFT_RECEIPT');
  await run(t=>rcv.cancelReceiptDraft(t,staff(),d2.receiptId));

  // Assessment: an abnormal answer needs a reason and a note; it opens an issue; a revision cancels it again
  const abnormal={productCondition:'normal',documentation:'incomplete',itemCorrectness:'correct',coldChainApplicable:false,hasComplaint:false,note:'ไม่มีใบ COA',reasonCodes:[] as string[]};
  expect(await code(run(t=>rcv.completeAssessment(t,staff(),draft.receiptId,abnormal)))).toBe('STOCK_ASSESSMENT_REASON_REQUIRED');
  expect(await code(run(t=>rcv.completeAssessment(t,staff(),draft.receiptId,{...abnormal,note:null,reasonCodes:['documentation_pending']})))).toBe('STOCK_ASSESSMENT_NOTE_REQUIRED');
  expect(await code(run(t=>rcv.completeAssessment(t,staff(),draft.receiptId,{...abnormal,documentation:'complete',note:null,reasonCodes:['urgent_need']})))).toBe('STOCK_ASSESSMENT_REASON_NOT_ALLOWED');
  await run(t=>rcv.completeAssessment(t,staff(),draft.receiptId,{...abnormal,reasonCodes:['documentation_pending']}));
  expect(await code(run(t=>rcv.completeAssessment(t,staff(),draft.receiptId,{...abnormal,reasonCodes:['documentation_pending']})))).toBe('STOCK_ASSESSMENT_ALREADY_COMPLETED');
  issues=await run(t=>rcv.listVendorIssues(t,staff(),vendor.id));
  expect(issues.find(i=>i.issueType==='documentation_discrepancy')).toMatchObject({sourceKind:'assessment',status:'open',description:'ไม่มีใบ COA'});
  const assessmentId=(await run(t=>rcv.receivingWorkspace(t,staff()))).receipts.find(r=>r.id===draft.receiptId)!.assessment!.id;
  const allGood={productCondition:'normal',documentation:'complete',itemCorrectness:'correct',coldChainApplicable:false,hasComplaint:false,note:'ได้รับ COA แล้ว',reasonCodes:[] as string[]};
  await run(t=>rcv.reviseAssessment(t,staff(),assessmentId,allGood));
  expect(await code(run(t=>rcv.reviseAssessment(t,staff(),assessmentId,allGood)))).toBe('STOCK_ASSESSMENT_UNCHANGED');
  issues=await run(t=>rcv.listVendorIssues(t,staff(),vendor.id));
  expect(issues.find(i=>i.issueType==='documentation_discrepancy')).toMatchObject({status:'cancelled',cancelledReason:'assessment_corrected'});
  expect((await run(t=>rcv.receivingWorkspace(t,staff()))).receipts.find(r=>r.id===draft.receiptId)!.assessment).toMatchObject({status:'completed',acceptanceDecision:'accepted',revisionCount:1});

  // Close short: the outstanding line becomes a quantity issue and the invoice closes; a closed invoice receives nothing more
  await run(t=>rcv.closeInvoiceShort(t,staff(),inv.invoiceId,{reason:'ผู้ขายแจ้งของหมด'}));
  expect(await code(run(t=>rcv.closeInvoiceShort(t,staff(),inv.invoiceId,{reason:'ซ้ำ'})))).toBe('STOCK_INVOICE_NOT_OPEN');
  ws=await run(t=>rcv.receivingWorkspace(t,staff()));
  expect(ws.invoices.find(i=>i.id===inv.invoiceId)).toMatchObject({status:'closed',closedShortReason:'ผู้ขายแจ้งของหมด'});
  expect(ws.invoices.find(i=>i.id===inv.invoiceId)!.lines.map(l=>l.closureState)).toEqual(['complete','short_closed']);
  expect(await code(run(t=>rcv.createReceiptDraft(t,staff(),{vendorId:vendor.id,invoiceId:inv.invoiceId,lines:[{stockItemId:tips.id,lotNumber:'T3',expiryDate:plus(12),locationId:loc.id,receivedQty:1}]})))).toBe('STOCK_INVOICE_NOT_OPEN');
  issues=await run(t=>rcv.listVendorIssues(t,staff(),vendor.id));
  const qtyIssue=issues.find(i=>i.issueType==='quantity_discrepancy')!;
  expect(qtyIssue.description).toBe('จำนวนส่งมอบไม่ครบ: tips สั่ง 3 รับ 1 ค้าง 2 · ผู้ขายแจ้งของหมด');

  // Issues: resolve needs an action and a note; cancelling "other" needs a note
  await run(t=>rcv.updateVendorIssue(t,staff(),vendor.id,qtyIssue.id,{action:'resolve',resolutionAction:'credit_note_received',note:'ได้รับใบลดหนี้'}));
  expect(await code(run(t=>rcv.updateVendorIssue(t,staff(),vendor.id,qtyIssue.id,{action:'resolve',resolutionAction:'other',note:'x'})))).toBe('STOCK_ISSUE_NOT_OPEN');
  const manual=await run(t=>rcv.openVendorIssue(t,staff(),vendor.id,{issueType:'complaint',description:'ส่งช้า'}));
  expect(await code(run(t=>rcv.updateVendorIssue(t,staff(),vendor.id,manual.issueId,{action:'cancel',reason:'other'})))).toBe('STOCK_ISSUE_CANCEL_NOTE_REQUIRED');
  await run(t=>rcv.updateVendorIssue(t,staff(),vendor.id,manual.issueId,{action:'cancel',reason:'opened_in_error'}));

  // Live performance: delivery 1/2, shelf life 1/2, 3 assessment criteria 1/1, cold chain N/A, complaints 1/1, corrective 1/2 (expiry issue still open)
  const perf=await run(t=>ev.vendorPerformance(t,u.auditor as Staff,vendor.id,fy));
  expect(perf.coverage).toMatchObject({completed:1,pending:0,percentage:100});
  expect(perf.criteria.map(c=>[c.criterionCode,c.numerator,c.denominator])).toEqual([['delivery_completeness',1,2],['shelf_life',1,2],['product_packaging',1,1],['documentation',1,1],
   ['item_correctness',1,1],['cold_chain',0,0],['complaint_performance',1,1],['corrective_action',1,2]]);

  // Annual evaluation: the policy is a proposal until approved; three signers with a position and a signature are required
  const draftRev=await run(t=>ev.createAnnualDraft(t,staff(),vendor.id,{fiscalYear:fy}));
  expect((await run(t=>ev.createAnnualDraft(t,staff(),vendor.id,{fiscalYear:fy}))).revisionId).toBe(draftRev.revisionId);
  const text={summary:'',strengths:'',risksConcerns:'',recommendations:''};
  const signers={evaluatorId:u.staff.id,reviewerId:u.staff2.id,approverId:admin.id};
  expect(await code(run(t=>ev.finalizeAnnual(t,staff(),draftRev.revisionId,{...text,...signers})))).toBe('STOCK_SIGNER_POSITION_REQUIRED');
  for(const [who,pos] of [[u.staff,'นักเทคนิคการแพทย์'],[u.staff2,'หัวหน้างาน'],[admin,'หัวหน้ากลุ่มงาน']] as const)await run(t=>ev.setPosition(t,staff(),{userId:who.id,position:pos}));
  expect(await code(run(t=>ev.finalizeAnnual(t,staff(),draftRev.revisionId,{...text,...signers})))).toBe('STOCK_POLICY_NOT_APPROVED');
  const policy=(await run(t=>ev.listPolicies(t,staff()))).find(p=>p.version==='VE-POLICY-V1')!;
  expect(policy).toMatchObject({status:'proposed',passThreshold:80,minimumCoveragePercent:80,effectiveFromFiscalYear:2569});
  expect(policy.criteria.map(c=>c.weight)).toEqual([20,15,10,10,15,15,10,5]);
  expect(await code(run(t=>ev.savePolicyProposal(t,staff(),{policyId:policy.id,version:'VE-POLICY-V1',effectiveFromFiscalYear:2569,effectiveToFiscalYear:null,passThreshold:80,minimumCoveragePercent:80,
   coverageStartDate:'2026-09-23',note:'',criteria:policy.criteria.map(c=>({criterionCode:c.criterionCode,weight:c.criterionCode==='shelf_life'?20:c.weight!}))})))).toBe('STOCK_POLICY_WEIGHT_TOTAL');
  await run(t=>ev.approvePolicy(t,staff(),policy.id));
  expect(await code(db.query("UPDATE stock_vendor_evaluation_policy SET pass_threshold=50 WHERE id=$1",[policy.id]))).toBe('STOCK_POLICY_FROZEN');
  await run(t=>ev.refreshAnnualDraft(t,staff(),draftRev.revisionId));
  expect(await code(run(t=>ev.finalizeAnnual(t,staff(),draftRev.revisionId,{...text,...signers})))).toBe('STOCK_ANNUAL_SIGNATURE_MISSING');
  for(const who of [u.staff,u.staff2,admin])await run(t=>ev.saveSignature(t,who as Staff,{png:PNG}));
  expect(await code(run(t=>ev.saveSignature(t,staff(),{png:'data:image/png;base64,AAAA'})))).toBe('STOCK_SIGNATURE_INVALID');
  // New evidence after the draft makes it stale until refreshed
  await run(t=>rcv.openVendorIssue(t,staff(),vendor.id,{issueType:'other',description:'โทรไม่รับ'})).then(r=>run(t=>rcv.updateVendorIssue(t,staff(),vendor.id,r.issueId,{action:'cancel',reason:'duplicate'})));
  const extra=await run(t=>rcv.openVendorIssue(t,staff(),vendor.id,{issueType:'other',description:'ใบกำกับภาษีผิด'}));
  expect((await run(t=>ev.getAnnualRevision(t,staff(),draftRev.revisionId))).evidenceStale).toBe(true);
  expect(await code(run(t=>ev.finalizeAnnual(t,staff(),draftRev.revisionId,{...text,...signers})))).toBe('STOCK_ANNUAL_EVIDENCE_STALE');
  await run(t=>rcv.updateVendorIssue(t,staff(),vendor.id,extra.issueId,{action:'cancel',reason:'duplicate'}));
  await run(t=>ev.refreshAnnualDraft(t,staff(),draftRev.revisionId));
  expect((await run(t=>ev.getAnnualRevision(t,staff(),draftRev.revisionId))).evidenceStale).toBe(false);
  // Score over the criteria with data (cold chain drops out, weight 85): (10+7.5+10+10+15+10+2.5)/85*100 = 76.47 < 80 -> fail
  const fin=await run(t=>ev.finalizeAnnual(t,staff(),draftRev.revisionId,{...text,summary:'ส่งของไม่ครบ',...signers}));
  expect(fin.reportNumber).toBe(`VE-${fy}-0001`);
  const rev=await run(t=>ev.getAnnualRevision(t,u.auditor as Staff,draftRev.revisionId));
  expect(rev).toMatchObject({status:'final',isCurrent:true,evaluatorName:'ผู้ใช้จำลอง lab',evaluatorPosition:'นักเทคนิคการแพทย์'});
  expect(rev.frozen).toMatchObject({score:76.47,result:'fail',policy:{version:'VE-POLICY-V1',passThreshold:80},judgment:{summary:'ส่งของไม่ครบ',strengths:''}});
  expect(rev.signatures.approver).toBe(PNG);
  expect(await code(db.query("UPDATE stock_vendor_annual_revision SET judgment_summary='x' WHERE id=$1",[draftRev.revisionId]))).toBe('STOCK_ANNUAL_REVISION_IMMUTABLE');

  // A failed report opens one follow-up; moving it on needs an owner, a due date and a plan; closing needs a resolution
  const [f]=await run(t=>ev.listFollowups(t,staff(),vendor.id));
  expect(f).toMatchObject({status:'open',reportNumber:`VE-${fy}-0001`});
  const fu={status:'in_progress',responsibleUserId:null,dueDate:null,actionPlan:'',resolutionNote:'',expectedUpdatedAt:f.updatedAt};
  expect(await code(run(t=>ev.updateFollowup(t,staff(),vendor.id,f.id,fu)))).toBe('STOCK_FOLLOWUP_PLAN_REQUIRED');
  expect(await code(run(t=>ev.updateFollowup(t,staff(),vendor.id,f.id,{...fu,responsibleUserId:u.anc.id,dueDate:plus(1),actionPlan:'ประชุมผู้ขาย'})))).toBe('STOCK_FOLLOWUP_OWNER_INVALID');
  await run(t=>ev.updateFollowup(t,staff(),vendor.id,f.id,{...fu,responsibleUserId:u.staff.id,dueDate:plus(1),actionPlan:'ประชุมผู้ขาย'}));
  expect(await code(run(t=>ev.updateFollowup(t,staff(),vendor.id,f.id,fu)))).toBe('STALE_VERSION');

  // A change after a final report is a new revision that supersedes it, keeping the text and signers
  const next=await run(t=>ev.createAnnualDraft(t,staff(),vendor.id,{fiscalYear:fy}));
  expect(next.revisionId).not.toBe(draftRev.revisionId);
  const revs=await run(t=>ev.listAnnualRevisions(t,staff(),vendor.id));
  expect(revs.map(r=>[r.revisionNumber,r.status])).toEqual([[2,'draft'],[1,'final']]);
  expect(revs[0]).toMatchObject({summary:'ส่งของไม่ครบ',evaluatorId:u.staff.id});

  // Permissions: the auditor reads only; ANC sees nothing; signatures are never readable by the web role's tables
  expect(await code(run(t=>rcv.completeAssessment(t,u.auditor as Staff,draft.receiptId,allGood)))).toBe('FORBIDDEN');
  expect(await code(run(t=>rcv.receivingWorkspace(t,u.anc as Staff)))).toBe('FORBIDDEN');
  expect(await code(run(t=>t.query('SELECT stock_complete_assessment($1,$2,$3)',[u.auditor.id,draft.receiptId,JSON.stringify(allGood)])))).toBe('STOCK_ACTOR_REQUIRED');
 });
});
