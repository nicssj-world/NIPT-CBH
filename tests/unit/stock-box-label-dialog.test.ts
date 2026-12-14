import {it,expect} from 'vitest';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {chromium,expect as browserExpect} from '@playwright/test';

// Owner 2026-12-14: "พิมพ์ฉลากกล่อง" lets the person choose "วันที่รับ"; today (Bangkok) by default. The preview and the print use it.
const component=fileURLToPath(new URL('../../src/components/stock/box-label-dialog.tsx',import.meta.url));
const today=(()=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;})();
it('the box-label dialog sends the chosen date received to the preview, today by default, and waits for a valid date',async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import{BoxLabelDialog}from ${JSON.stringify(component)};
  createRoot(document.getElementById('root')).render(React.createElement(BoxLabelDialog,{onClose(){}}));`,resolveDir:process.cwd(),loader:'tsx'},
  bundle:true,write:false,format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'}});
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage(),asked:string[]=[];
  await page.route('**/api/stock/box-labels*',r=>{asked.push(new URL(r.request().url()).search);return r.fulfill({contentType:'text/html',body:'<p>labels</p>'});});
  await page.route('http://app.test/',r=>r.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
  await page.goto('http://app.test/');await page.addScriptTag({content:bundle.outputFiles[0].text});
  const date=page.getByRole('textbox',{name:'วันที่รับ',exact:true}),print=page.getByRole('button',{name:'พิมพ์'});
  const [y,m,d]=today.split('-');await browserExpect(date).toHaveValue(`${d}/${m}/${Number(y)+543}`);
  await page.getByLabel('จำนวนทั้งหมด (กล่อง)').fill('3');
  await browserExpect(page.locator('iframe')).toHaveAttribute('src',`/api/stock/box-labels?total=3&date=${today}`);await browserExpect(print).toBeEnabled();
  await date.fill('28112569');await date.blur();
  await browserExpect(page.locator('iframe')).toHaveAttribute('src','/api/stock/box-labels?total=3&date=2026-11-28');await browserExpect(print).toBeEnabled();
  expect(asked.at(-1)).toBe('?total=3&date=2026-11-28');
  await date.fill('');await date.blur();
  await browserExpect(page.locator('iframe')).toHaveCount(0);await browserExpect(page.getByText('กรอกวันที่รับ')).toBeVisible();await browserExpect(print).toBeDisabled();
 }finally{await browser.close();}
},60000);
