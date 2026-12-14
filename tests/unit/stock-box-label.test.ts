import {beforeEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
import {chromium} from 'playwright';
const calls=vi.hoisted(()=>({protect:vi.fn()}));
vi.mock('../../src/server/http',async original=>({...(await original<typeof import('../../src/server/http')>()),protect:calls.protect}));
import {buildBoxLabelsHtml} from '../../packages/stock/box-label';
import {GET} from '../../src/app/api/stock/box-labels/route';
import {config} from '../../src/proxy';

// Owner 2026-12-03: box labels, not tied to any item. "จำนวนทั้งหมด" N gives halves 1/N … N/N on the 50 × 20 mm sticker split in two,
// each with the print date as "วันที่รับ" (Buddhist Era).
const halves=(html:string)=>[...html.matchAll(/<div class="half[^"]*">(.*?)<\/div><!--\/half-->/g)].map(m=>m[1].replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim());
const stickers=(html:string)=>html.split('<div class="sticker">').length-1;

describe('stock box labels',()=>{
 it('6 boxes print 1/6 … 6/6 on 3 stickers, each half with the date received',()=>{
  const html=buildBoxLabelsHtml(6,'2026-12-03');
  expect(stickers(html)).toBe(3);
  expect(halves(html)).toEqual([1,2,3,4,5,6].map(n=>`${n}/6 วันที่รับ: 03/12/2569`));
  expect(html).toContain('size: 50mm 20mm');
 });
 it('an odd total leaves the last right half empty',()=>{
  const html=buildBoxLabelsHtml(5,'2026-12-03');
  expect(stickers(html)).toBe(3);expect(halves(html)).toHaveLength(6);expect(halves(html)[4]).toBe('5/5 วันที่รับ: 03/12/2569');expect(halves(html)[5]).toBe('');
 });
 it('accepts 1 to 200 whole boxes only',()=>{
  expect(stickers(buildBoxLabelsHtml(1,'2026-12-03'))).toBe(1);expect(stickers(buildBoxLabelsHtml(200,'2026-12-03'))).toBe(100);
  for(const bad of [0,201,-1,1.5,Number.NaN])expect(()=>buildBoxLabelsHtml(bad,'2026-12-03')).toThrow('STOCK_BOX_LABEL_TOTAL_INVALID');
 });
 it('the widest label fits its half at the real size, one sticker per page',async()=>{
  const browser=await chromium.launch();
  try{
   const page=await browser.newPage();await page.setContent(buildBoxLabelsHtml(200,'2026-12-28'));await page.emulateMedia({media:'print'});
   const bad=await page.evaluate(()=>[...document.querySelectorAll('.half')].flatMap(h=>{const hr=h.getBoundingClientRect();return [...h.children].filter(c=>{const range=document.createRange();range.selectNodeContents(c);const t=range.getBoundingClientRect();
    return t.left<hr.left+2*96/25.4||t.right>hr.right-0.5*96/25.4||t.top<hr.top||t.bottom>hr.bottom;}).map(c=>c.textContent);}));
   expect(bad).toEqual([]);
   const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
   const pdf=await getDocument({data:new Uint8Array(await page.pdf({preferCSSPageSize:true})),useSystemFonts:true}).promise;expect(pdf.numPages).toBe(100);
  }finally{await browser.close();}
 },120000);
});

describe('GET /api/stock/box-labels',()=>{
 beforeEach(()=>{vi.clearAllMocks();calls.protect.mockResolvedValue({id:'actor',roles:['LAB_STAFF']});});
 const get=(q:string)=>GET(new NextRequest(`http://127.0.0.1/api/stock/box-labels${q}`));
 it('answers the label sheet dated today in Bangkok, never cached and unable to run script',async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-03T18:30:00Z'));   // already 4 Dec in Bangkok
  try{
   const r=await get('?total=2');expect(r.status).toBe(200);expect(await r.text()).toContain('04/12/2569');
   expect(r.headers.get('cache-control')).toMatch(/no-store/);expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
   expect(calls.protect).toHaveBeenCalledWith(expect.anything(),'stock.write',{},'write');
  }finally{vi.useRealTimers();}
 });
 it('prints the chosen date received (Owner 2026-12-14); an empty date means today',async()=>{
  const r=await get('?total=2&date=2026-11-28');expect(r.status).toBe(200);const html=await r.text();
  expect(halves(html)).toEqual(['1/2 วันที่รับ: 28/11/2569','2/2 วันที่รับ: 28/11/2569']);
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-14T03:00:00Z'));
  try{expect(await (await get('?total=1&date=')).text()).toContain('14/12/2569');}finally{vi.useRealTimers();}
 });
 it('refuses a date that is not a real calendar day',async()=>{
  for(const q of ['?total=2&date=2026-02-30','?total=2&date=28/11/2569','?total=2&date=2026-13-01','?total=2&date=abc']){const r=await get(q);expect(r.status,q).toBe(422);expect(await r.text(),q).toContain('STOCK_BOX_LABEL_DATE_INVALID');}
  expect(()=>buildBoxLabelsHtml(2,'2026-02-30')).toThrow('STOCK_BOX_LABEL_DATE_INVALID');
 });
 it('refuses a missing or out-of-range total',async()=>{for(const q of ['','?total=0','?total=201','?total=abc','?total=2.5'])expect((await get(q)).status,q).toBe(422);});
 it('refuses a caller without stock rights',async()=>{calls.protect.mockRejectedValue(new Error('FORBIDDEN'));expect((await get('?total=2')).status).toBe(403);});
 it('keeps the app page policy off this document, so its own style applies',()=>{
  const matcher=new RegExp(`^${config.matcher[0]}$`);
  expect(matcher.test('/api/stock/box-labels')).toBe(false);expect(matcher.test('/api/stock/receive')).toBe(true);expect(matcher.test('/stock')).toBe(true);
 });
});
