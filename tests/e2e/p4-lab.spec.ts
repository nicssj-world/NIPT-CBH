import {test,expect,type Page,type Browser} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {signInSyntheticBrowser} from "../helpers/browser-auth";
import {randomUUID} from "node:crypto";
import {Client} from "pg";
import {browserFixtureDatabaseUrl} from "../helpers/browser-database";
import {tx,setPendingPolicy,syntheticCase,receiveS1} from "../helpers/lab";
import type {Queryable} from "../../packages/db/connection";
import type {Principal} from "../../packages/security/policy";

test.beforeEach(async({context})=>{await context.setExtraHTTPHeaders({"x-real-ip":"synthetic-e2e-"+randomUUID()});});
async function login(page:Page,username:string){
 await signInSyntheticBrowser(page,username);
}
async function as(browser:Browser,username:string){const c=await browser.newContext({baseURL:process.env.E2E_BASE_URL??"http://127.0.0.1:3000",ignoreHTTPSErrors:process.env.E2E_IGNORE_LOCAL_TLS==="1",extraHTTPHeaders:{"x-real-ip":"synthetic-e2e-"+randomUUID()}});const p=await c.newPage();await login(p,username);return {page:p,close:()=>c.close()};}
async function labPost(page:Page,path:string,body:unknown){
 const token=(await page.context().cookies()).find(c=>c.name==="nipt_csrf")?.value??"";
 return page.request.post(path,{headers:{origin:new URL(page.url()).origin,"x-csrf-token":token,"content-type":"application/json"},data:body});
}
/** A fresh Draft batch (the single-assembling-batch rule would otherwise reopen an older one). */
async function freshBatch(page:Page){
 await fixtureQuery("UPDATE lab_batch SET state='Cancelled',cancelled_by=(SELECT id FROM app_user WHERE username='synthetic.lab'),cancelled_at=now(),cancel_reason='SYNTHETIC e2e isolation' WHERE state='Draft'");
 const r=await labPost(page,"/api/p4/batches",{});expect(r.ok(),`${r.status()} ${await r.text()}`).toBe(true);
 return (await r.json()).batchId as string;
}
const AA_TAGS=["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"];
const axe=async(page:Page)=>expect((await new AxeBuilder({page}).withTags(AA_TAGS).analyze()).violations).toEqual([]);

/** Fixture owner plays HIS + P2 evidence on the reserved browser DB, then activates the labelled synthetic gate policy (maker-checker). */
async function labFixture(count:number){
 const db=new Client({connectionString:browserFixtureDatabaseUrl()});await db.connect();const q=db as unknown as Queryable;
 try{
  const id=async(u:string)=>(await db.query<{id:string}>("SELECT id FROM app_user WHERE username=$1",[u])).rows[0].id;
  const p=(i:string,role:string)=>({id:i,roles:[role],unitIds:[],permissions:[]}) as unknown as Principal;
  const staff=p(await id("synthetic.lab"),"LAB_STAFF"),certifier=p(await id("synthetic.certifier"),"LAB_CERTIFIER"),approver=p(await id("synthetic.approver"),"CLINICAL_APPROVER");
  const unit=(await db.query<{id:string}>("SELECT id FROM unit WHERE code='SYNTHETIC_ANC'")).rows[0].id;
  // Isolate this run: an older Draft batch would otherwise be reopened (single assembling batch rule).
  await db.query("UPDATE lab_batch SET state='Cancelled',cancelled_by=$1,cancelled_at=now(),cancel_reason='SYNTHETIC e2e isolation' WHERE state='Draft'",[staff.id]);
  const active=(await db.query<{v:string|null}>("SELECT r.value->>'pendingGovernanceGate' v FROM setting_active a JOIN settings_revision r ON r.id=a.revision_id WHERE a.setting_key='laboratory'")).rows[0]?.v;
  if(active!=="PROCEED_SYNTHETIC_LABELLED")await setPendingPolicy(q,{certifier,approver},"PROCEED_SYNTHETIC_LABELLED");
  const cases=[];for(let i=0;i<count;i++){const c=await tx(q,t=>syntheticCase(t,{staff,unit},{pregnancy:i===1?"Twins":"Singleton"}));await tx(q,t=>receiveS1(t,c,new Date(Date.now()-(count-i)*60000)));cases.push(c);}
  return cases;
 }finally{await db.end();}
}
const fixtureQuery=async<T extends Record<string,unknown>>(sql:string,params:unknown[]=[])=>{const db=new Client({connectionString:browserFixtureDatabaseUrl()});await db.connect();try{return (await db.query<T>(sql,params)).rows;}finally{await db.end();}};

for(const width of [375,768,1280])test(`P4 Lab worklist is accessible and responsive at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:900});await login(page,"synthetic.lab");
 if(await page.getByRole("button",{name:"เปิดเมนูหลัก",exact:true}).isVisible())await page.getByRole("button",{name:"เปิดเมนูหลัก",exact:true}).click();await page.getByRole("navigation",{name:"เมนูหลัก"}).getByRole("link",{name:"งาน Lab"}).click();
 await expect(page.getByRole("heading",{level:1,name:"งาน Lab — คิวตัวอย่าง"})).toBeVisible();
 await expect(page.getByRole("tab",{name:/พร้อมเข้าตรวจ/})).toHaveAttribute("aria-selected","true");
 // OWNER-LAB-029: the worklist row states the receipt source in its own cell ("รับใน HIS") next to "รอบที่ 1".
 await expect(page.getByRole("cell",{name:/รับใน HIS/}).first()).toBeVisible();
 await expect(page.getByRole("button",{name:/รับสิ่งส่งตรวจ.*HIS/})).toHaveCount(0); // no second S1 receipt
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await axe(page);
 await page.goto("/lab/batches");await expect(page.getByRole("heading",{level:1,name:"Batch / Task List"})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await axe(page);
});

test("P4 journey: labels (4 stickers/8 halves) → batch → plan check → finalize → Pre-work → execution → second-person review",async({page,browser})=>{
 test.setTimeout(180000);
 const cases=await labFixture(2);
 await page.setViewportSize({width:1440,height:1000});await login(page,"synthetic.lab");await page.goto("/lab");
 await page.getByLabel("ค้นหา LN / HN / LN Halos / Sample ID / Run").fill(cases[0].ln);
 const row=page.getByRole("row",{name:new RegExp(cases[0].ln)});await expect(row).toBeVisible();
 await expect(row.getByText("ยังไม่พิมพ์")).toBeVisible();
 // Labels: preview and print the exact Genomic-CBH layout from the issued LN Halos.
 await row.getByRole("button",{name:"ฉลาก",exact:true}).click();
 const dialog=page.getByRole("dialog",{name:/^ฉลากหลอด /});await expect(dialog).toBeVisible();
 const sheet=dialog.frameLocator("iframe");await expect(sheet.locator(".sticker")).toHaveCount(4);await expect(sheet.locator(".half")).toHaveCount(8);
 await expect(sheet.locator(".patient-ln").filter({hasText:`LN: ${cases[0].ln}`})).toHaveCount(8);
 // OWNER-LAB-004/026: each half carries a Code 128 barcode (the earlier no-barcode layout is superseded).
 await expect(sheet.locator("svg.bc")).toHaveCount(8);
 await axe(page);
 await dialog.getByRole("button",{name:"พิมพ์",exact:true}).click();
 await expect(dialog.locator('[role="status"]:not([popover])')).toContainText("บันทึกการพิมพ์แล้ว");
 await dialog.getByRole("button",{name:"ปิด"}).last().click();
 const jobs=await fixtureQuery<{kind:string;n:number}>("SELECT j.kind,j.sample_count n FROM label_print_job j JOIN label_print_item i ON i.job_id=j.id WHERE i.round_id=$1",[cases[0].roundId]);
 expect(jobs).toEqual([{kind:"PRINT",n:1}]);
 // Reprint requires a reason and never issues a number.
 await page.getByLabel("ค้นหา LN / HN / LN Halos / Sample ID / Run").fill("");
 // Owner 2026-11-11: row ticks choose the samples to print; a sample whose labels are already printed is greyed out and cannot be ticked.
 const printedRow=page.getByRole("row",{name:new RegExp(cases[0].ln)});await expect(printedRow).toHaveClass(/label-printed/);await expect(printedRow.getByRole("checkbox")).toBeEnabled(); // Owner 2026-12-25: tickable by hand for ส่ง OUT LAB
 await page.getByRole("row",{name:new RegExp(cases[1].ln)}).getByRole("checkbox").check();
 await expect(page.getByText("เลือก 1 รายการ",{exact:true})).toBeVisible();
 await page.locator(".bulk-bar").getByRole("button").first().click();
 const first=page.getByRole("dialog",{name:/^ฉลากหลอด /});await expect(first.frameLocator("iframe").locator(".sticker")).toHaveCount(4);
 await first.getByRole("button",{name:"พิมพ์",exact:true}).click();await expect(first.locator('[role="status"]:not([popover])')).toContainText("บันทึกการพิมพ์แล้ว");
 await first.getByRole("button",{name:"ปิด"}).last().click();
 // Reprint of the printed sample goes through its own row button: the note is optional, the reprint is audited and never issues a number (OWNER-LAB-025).
 await printedRow.getByRole("button",{name:"ฉลาก",exact:true}).click();
 const multi=page.getByRole("dialog",{name:/^ฉลากหลอด /});await expect(multi.frameLocator("iframe").locator(".sticker")).toHaveCount(4);
 await expect(multi.getByRole("button",{name:"พิมพ์ซ้ำ",exact:true})).toBeEnabled();
 await multi.getByLabel("หมายเหตุการพิมพ์ซ้ำ (ไม่บังคับ)").fill("สติ๊กเกอร์เสียหาย");
 await multi.getByRole("button",{name:"พิมพ์ซ้ำ",exact:true}).click();await expect(multi.locator('[role="status"]:not([popover])')).toContainText("LN Halos เดิม");
 await multi.getByRole("button",{name:"ปิด"}).last().click();
 expect(await fixtureQuery("SELECT 1 FROM specimen_lab_number WHERE round_id=ANY($1::uuid[])",[cases.map(c=>c.roundId)])).toHaveLength(2);
 // Add both to a Batch from the Task page: the Lab page has no bulk "add to Batch" any more, so each sample goes to an exact slot (control slots skipped).
 const batchId=await freshBatch(page);await page.goto(`/lab/batches/${batchId}?task=1`);
 const fill=page.locator("details.task-exact-fill").first();await fill.locator("summary").click();
 for(const [i,c] of cases.entries()){
  await fill.locator("#find-FILL").fill(c.ln);
  const sample=fill.locator("#sample-FILL");await expect(sample.locator("option")).toHaveCount(2);await sample.selectOption({index:1});
  await fill.locator("#slot-FILL").selectOption(String(i+2));
  await fill.locator("button.button.secondary").last().click();
  await expect.poll(async()=>Boolean((await page.request.get(`/api/p4/batches/${batchId}`).then(r=>r.json()) as {slots:{slot:number;assignment:unknown}[]}).slots.find(x=>x.slot===i+2)?.assignment)).toBe(true);
 }
 await expect(page.getByRole("heading",{level:1,name:/^Run\d{3}\/\d{4}$/})).toBeVisible();
 await expect(page.getByRole("row",{name:/^1 A1/}).getByText("PC")).toBeVisible();
 await axe(page);
 // Plan → plan check (not pipetting evidence) → Finalize Gate → immutable snapshot.
 {const today=new Date(Date.now()+7*3600000).toISOString().slice(0,10).split("-");const planDate=page.getByLabel("วันที่ทำ Library Preparation ที่วางแผน (ใช้สร้างรหัส Control)");await planDate.fill(`${today[2]}/${today[1]}/${Number(today[0])+543}`);await planDate.blur();} // BE input (Owner decision, Plan Rev 3.4 §7)
 await page.getByRole("button",{name:"บันทึกข้อมูลแผน"}).click();await expect(page.locator('[role="status"]:not([popover])')).toContainText("บันทึกข้อมูลแผนแล้ว");
 await page.getByRole("button",{name:"ยืนยันแผนตำแหน่ง"}).click();
 const check=page.getByRole("dialog",{name:/ยืนยันแผนตำแหน่ง/});await expect(check.getByText("ไม่ใช่การยืนยันว่าดูดตัวอย่างแล้ว")).toBeVisible();
 for(const box of await check.getByRole("checkbox").all())await box.check();
 await check.getByRole("button",{name:"ยืนยันแผน"}).click();
 await page.getByRole("button",{name:"ล็อกตำแหน่ง Task List"}).click();await expect(page.locator('[role="status"]:not([popover])')).toContainText("ล็อกตำแหน่งแล้ว");
 await expect(page.getByRole("button",{name:"บันทึก ✓"})).toHaveCount(0); // no ✓ before execution
 await page.getByRole("button",{name:"ออกใบงาน Pre-work (F2)"}).click();await expect(page.locator('[role="status"]:not([popover])')).toContainText("ออกใบงาน Pre-work");
 await expect(page.getByRole("row",{name:/F2 Task List 1 · Pre-work/})).toContainText("มีผล");
 const pdf=await page.request.get(`/api/p4/documents/${(await fixtureQuery<{id:string}>("SELECT d.id FROM lab_document d JOIN lab_slot_assignment a ON a.batch_id=d.batch_id WHERE a.attempt_id=(SELECT id FROM analytical_attempt WHERE round_id=$1) AND d.form='F2' ORDER BY d.issued_at DESC LIMIT 1",[cases[0].roundId]))[0].id}`);
 expect(pdf.headers()["content-type"]).toBe("application/pdf");expect((await pdf.body()).subarray(0,5).toString()).toBe("%PDF-");
 // Physical execution: server-time anchor, ✓ recorded only now, then a different person verifies.
 await page.getByRole("button",{name:"เริ่มปฏิบัติงานจริง"}).click();await expect(page.locator('[role="status"]:not([popover])')).toContainText("บันทึกเริ่มปฏิบัติแล้ว");
 await page.getByRole("button",{name:"บันทึก ✓"}).first().click();
 const tr=page.getByRole("dialog",{name:/ตรวจ Lab number ตำแหน่ง 1/});await tr.getByRole("button",{name:"บันทึก ✓ ก่อน/หลังดูด"}).click();
 await expect(page.locator('[role="status"]:not([popover])')).toContainText("รอทวนสอบ");
 await expect(page.getByRole("heading",{name:/รอทวนสอบโดยคนที่สอง \(1\)/})).toBeVisible();
 await expect(page.getByText("(ของคุณ — ทวนสอบเองไม่ได้)")).toBeVisible();
 const cert=await as(browser,"synthetic.certifier");
 try{
  await cert.page.goto(page.url());await cert.page.getByRole("checkbox",{name:/✓ ตรวจ Lab number/}).check();
  await cert.page.getByRole("button",{name:/ยืนยันตรงกับต้นทาง \(1\)/}).click();await expect(cert.page.locator('[role="status"]:not([popover])')).toContainText("ทวนสอบแล้ว");
  await expect(cert.page.getByText("ทำแล้ว (ทวนสอบ)").first()).toBeVisible();
 }finally{await cert.close();}
});

test("P4 RBAC: ANC sees no Lab screens and the Lab APIs refuse ANC and Auditor writes",async({browser})=>{
 const anc=await as(browser,"synthetic.anc");
 try{
  await expect(anc.page.getByRole("navigation",{name:"เมนูหลัก"}).getByRole("link",{name:"งาน Lab"})).toHaveCount(0);
  await anc.page.goto("/lab");await expect(anc.page.getByText("ไม่มีสิทธิ์เปิดคิวงาน Lab")).toBeVisible();
  const me=await anc.page.request.get("/api/me").then(r=>r.json());
  expect((await anc.page.request.get("/api/p4/worklist")).status()).toBe(403);
  expect((await anc.page.request.post("/api/p4/batches",{headers:{"x-csrf-token":me.csrf,"content-type":"application/json"},data:{}})).status()).toBe(403);
 }finally{await anc.close();}
 const auditor=await as(browser,"synthetic.auditor");
 try{
  expect((await auditor.page.request.get("/api/p4/worklist")).status()).toBe(200);
  const me=await auditor.page.request.get("/api/me").then(r=>r.json());
  expect((await auditor.page.request.post("/api/p4/labels",{headers:{"x-csrf-token":me.csrf,"content-type":"application/json"},data:{action:"preview",roundIds:[randomUUID()],includeName:false}})).status()).toBe(403);
 }finally{await auditor.close();}
});

test("AT-SORT-01/02: registry receive column defaults newest first; Ready Queue defaults oldest first; both toggle with a direction arrow",async({page})=>{
 test.setTimeout(90000);
 const cases=await labFixture(2); // receipts 2 min and 1 min ago
 await page.setViewportSize({width:1280,height:900});await login(page,"synthetic.lab");
 await page.goto("/cases");
 // ANC UAT-FIX-001/002: the registry opens on "ลงทะเบียนใหม่ก่อน"; the receive-time button then cycles newest-first (↓) and oldest-first (↑).
 const lnOrder=async()=>(await page.locator(".registry-row strong").allTextContents()).map(t=>t.replace(/\D/g,""));
 await expect(page.getByRole("button",{name:/เรียงตามวันที่\/เวลารับสิ่งส่งตรวจ ปัจจุบันลงทะเบียนใหม่ก่อน/})).toBeVisible();
 await expect(page.getByRole("button",{name:"ลงทะเบียนใหม่ก่อน",exact:true})).toHaveAttribute("aria-pressed","true");
 await page.getByRole("button",{name:/เรียงตามวันที่\/เวลารับสิ่งส่งตรวจ ปัจจุบันลงทะเบียนใหม่ก่อน/}).click();
 const sortButton=page.getByRole("button",{name:/เรียงตามวันที่\/เวลารับสิ่งส่งตรวจ ปัจจุบันใหม่ไปเก่า/});await expect(sortButton).toContainText("↓");
 await expect.poll(async()=>{const o=await lnOrder();return o.indexOf(cases[1].ln)<o.indexOf(cases[0].ln);}).toBe(true);
 await sortButton.click();await expect(page.getByRole("button",{name:/ปัจจุบันเก่าไปใหม่/})).toContainText("↑");
 await expect.poll(async()=>{const o=await lnOrder();return o.indexOf(cases[0].ln)<o.indexOf(cases[1].ln);}).toBe(true);
 await axe(page);
 await page.goto("/lab");await page.getByRole("tab",{name:/ติดเงื่อนไข|พร้อมเข้าตรวจ/}).first().click();
 const header=page.getByRole("columnheader",{name:/วันที่\/เวลารับ/});await expect(header).toHaveAttribute("aria-sort","descending"); // Owner 2026-11-11: the Lab screen opens newest first; LN / HN is now the 3rd column
 const rows=async()=>(await page.locator("tbody tr td:nth-child(3)").allTextContents()).map(t=>t.replace(/\D/g,""));
 let r=await rows();expect(r.indexOf(cases[1].ln)).toBeLessThan(r.indexOf(cases[0].ln));
 await header.getByRole("button").click();await expect(header).toHaveAttribute("aria-sort","ascending");
 r=await rows();expect(r.indexOf(cases[0].ln)).toBeLessThan(r.indexOf(cases[1].ln));
 expect(await fixtureQuery("SELECT 1 FROM lab_slot_assignment a JOIN analytical_attempt t ON t.id=a.attempt_id WHERE t.round_id=ANY($1::uuid[])",[cases.map(c=>c.roundId)])).toHaveLength(0); // sorting never batches

});
