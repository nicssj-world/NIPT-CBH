import {it,expect,beforeAll,afterAll,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {PGlite} from '@electric-sql/pglite';
import {testDatabase} from '../helpers/database';
import {tx,labUsers,syntheticCase,receiveS1} from '../helpers/lab';
import {createDestruction,cancelDestruction,destructionList,destructionNumbers} from '../../packages/destruction/service';
import {authorize,type Principal,type Role} from '../../packages/security/policy';
import {bangkokIsoDay} from '../../packages/domain/thai-date';
import type {Queryable} from '../../packages/db/connection';
vi.mock('next/navigation',()=>({usePathname:()=>'/destruction',useRouter:()=>({replace(){},refresh(){}})}));
const {Navigation}=await import('../../src/components/navigation');

// Owner 2026-12-03: บันทึกการทำลาย (primary tubes). A record is a date, the actor and one or more LN Halos numbers or ranges, kept as entered.
// Destroyed numbers are no longer offered when adding and cannot be recorded twice; the register search always finds them. A wrong record is cancelled, never deleted.
let db:PGlite,u:Awaited<ReturnType<typeof labUsers>>,numbers:string[];
const q=()=>db as unknown as Queryable,run=<T>(fn:(t:Queryable)=>Promise<T>)=>tx(q(),fn);
const today=bangkokIsoDay();
beforeAll(async()=>{
 db=await testDatabase();u=await labUsers(db);
 for(let i=0;i<4;i++){const c=await run(t=>syntheticCase(t,u));await run(t=>receiveS1(t,c,new Date(Date.now()-(4-i)*60000)));}
 numbers=(await db.query<{ln_halos:string}>('SELECT ln_halos FROM specimen_lab_number ORDER BY ln_halos')).rows.map(r=>r.ln_halos);
 expect(numbers).toHaveLength(4);
});
afterAll(async()=>{await db.close();});
const create=(ranges:{from:string;to?:string|null}[],extra:Record<string,unknown>={})=>run(t=>createDestruction(t,u.staff,{destroyedOn:today,ranges,...extra}));
const list=(search='',user=u.staff)=>run(t=>destructionList(t,user,{q:search}));
const offered=async(search='')=>(await run(t=>destructionNumbers(t,u.staff,{q:search}))).numbers;

it('offers the LN Halos in the system until they are destroyed',async()=>{
 expect((await offered()).sort()).toEqual(numbers);expect(await offered(numbers[2].slice(-6))).toContain(numbers[2]);
});
it('records a range and a single number as entered, with who and when; suffixes are dropped',async()=>{
 await create([{from:numbers[0],to:numbers[1]+'D'},{from:numbers[3]+'-1'}],{note:'รอบทำลายจำลอง'});
 const r=await list();expect(r.total).toBe(1);
 expect(r.records[0]).toMatchObject({destroyedOn:today,note:'รอบทำลายจำลอง',createdBy:'ผู้ใช้จำลอง lab',tubeCount:3,cancelledAt:null,
  ranges:[{from:numbers[0],to:numbers[1]},{from:numbers[3],to:numbers[3]}]});
 expect(await offered()).toEqual([numbers[2]]);
 expect((await db.query("SELECT 1 FROM audit_chain WHERE action='SAMPLE_DESTRUCTION_RECORDED'")).rows).toHaveLength(1);
});
it('the register search still finds destroyed numbers, inside a range or alone',async()=>{
 for(const n of [numbers[0],numbers[1],numbers[3],numbers[3]+'D'])expect((await list(n)).total,n).toBe(1);
 expect((await list(numbers[2])).total).toBe(0);expect((await list(numbers[3].slice(-5))).total).toBe(1);
});
it('refuses a number or a range that covers an already destroyed one, saying which, when and by whom',async()=>{
 for(const ranges of [[{from:numbers[1]}],[{from:numbers[2],to:numbers[3]}]]){
  await expect(create(ranges)).rejects.toMatchObject({code:'DESTRUCTION_ALREADY_RECORDED',details:[expect.objectContaining({destroyedOn:today,createdBy:'ผู้ใช้จำลอง lab'})]});
 }
 expect((await list()).total).toBe(1);
});
it('refuses a future date, a bad number and a backwards range',async()=>{
 await expect(run(t=>createDestruction(t,u.staff,{destroyedOn:'2099-01-01',ranges:[{from:numbers[2]}]}))).rejects.toMatchObject({code:'DESTRUCTION_DATE_FUTURE'});
 await expect(create([{from:'123'}])).rejects.toThrow('LN_HALOS_RANGE_INVALID');
 await expect(create([{from:numbers[2],to:numbers[0]}])).rejects.toThrow('LN_HALOS_RANGE_ORDER');
 await expect(create([])).rejects.toThrow();
});
it('cancelling needs a reason, keeps the record and offers the numbers again; nothing can be rewritten or deleted',async()=>{
 const id=(await list()).records[0].id;
 await expect(run(t=>cancelDestruction(t,u.staff,{id,reason:'  '}))).rejects.toThrow();
 await run(t=>cancelDestruction(t,u.staff,{id,reason:'กรอกเลขผิด'}));
 const r=(await list(numbers[0])).records[0];expect(r).toMatchObject({cancelReason:'กรอกเลขผิด',cancelledBy:'ผู้ใช้จำลอง lab'});
 expect((await offered()).sort()).toEqual(numbers);
 await expect(run(t=>cancelDestruction(t,u.staff,{id,reason:'อีกครั้ง'}))).rejects.toMatchObject({code:'DESTRUCTION_ALREADY_CANCELLED'});
 await expect(db.query('DELETE FROM sample_destruction')).rejects.toThrow(/immutable/);
 await expect(db.query("UPDATE sample_destruction SET destroyed_on='2020-01-01'")).rejects.toThrow(/immutable/);
 await create([{from:numbers[0]}]);expect((await list()).total).toBe(2);
});
it('LAB_STAFF and APP_ADMIN record, the auditor only reads, others see nothing',async()=>{
 await expect(run(t=>createDestruction(t,u.auditor,{destroyedOn:today,ranges:[{from:numbers[2]}]}))).rejects.toMatchObject({code:'FORBIDDEN'});
 await expect(run(t=>destructionNumbers(t,u.auditor,{q:''}))).rejects.toMatchObject({code:'FORBIDDEN'});
 expect((await list('',u.auditor)).total).toBe(2);
 await expect(list('',u.anc)).rejects.toMatchObject({code:'FORBIDDEN'});
 const as=(role:Role):Principal=>({id:'u',roles:[role],unitIds:[],permissions:[]});
 for(const role of ['LAB_STAFF','APP_ADMIN'] as Role[])expect(authorize(as(role),'destruction.write',{},'write')).toBe(true);
 expect(authorize(as('AUDITOR'),'destruction.read',{},'read')).toBe(true);
 for(const role of ['ANC_NURSE','CLINICAL_APPROVER','IT_OPERATOR'] as Role[])expect(authorize(as(role),'destruction.read',{},'read')).toBe(false);
});
it('the web role may add and cancel only',async()=>{
 await db.exec('CREATE ROLE app_rw NOLOGIN');
 const grants=readFileSync('packages/db/roles.sql','utf8').split('\n').filter(l=>/sample_destruction/.test(l)&&!l.startsWith('--')&&/app_rw/.test(l));
 expect(grants.length).toBeGreaterThan(0);for(const g of grants)await db.exec(g);
 const can=async(p:string)=>(await db.query<{ok:boolean}>("SELECT has_table_privilege('app_rw','sample_destruction',$1) ok",[p])).rows[0].ok;
 expect(await can('SELECT')).toBe(true);expect(await can('INSERT')).toBe(true);expect(await can('DELETE')).toBe(false);expect(await can('UPDATE')).toBe(false);
 expect((await db.query<{ok:boolean}>("SELECT has_column_privilege('app_rw','sample_destruction','cancelled_at','UPDATE') ok")).rows[0].ok).toBe(true);
});
it('the menu shows บันทึกการทำลาย in ห้องปฏิบัติการ only with destruction.read',()=>{
 const base={canSeeCases:true,canSeeSettings:false,canSeeHealth:false,canSeeLab:true,canSeeStock:true,canSeeResults:true};
 const html=renderToStaticMarkup(createElement(Navigation,{...base,canSeeDestruction:true}));
 expect(html).toContain('href="/destruction"');expect(html).toContain('บันทึกการทำลาย');
 expect([...html.matchAll(/nav-group" aria-hidden="true">([^<]+)</g)].map(m=>m[1])).toEqual(['งานประจำ','ห้องปฏิบัติการ','ผลตรวจ']);
 expect(renderToStaticMarkup(createElement(Navigation,base))).not.toContain('/destruction');
});
