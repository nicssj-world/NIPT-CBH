import {it,expect,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {authorize,type Principal,type Role} from '../../packages/security/policy';
vi.mock('next/navigation',()=>({usePathname:()=>'/stock',useRouter:()=>({replace(){},refresh(){}})}));
const {Navigation}=await import('../../src/components/navigation');

const base={canSeeCases:true,canSeeSettings:false,canSeeHealth:false};
const links=(html:string)=>[...html.matchAll(/href="([^"]+)"/g)].map(m=>m[1]);
// Owner 2026-12-01: "น้ำยาและวัสดุ" sits in the ห้องปฏิบัติการ group, after ภาพประจำ Run, for whoever may read the stock.
it('shows น้ำยาและวัสดุ in the ห้องปฏิบัติการ group only with stock.read',()=>{
 const side=renderToStaticMarkup(createElement(Navigation,{...base,canSeeLab:true,canSeePhotos:true,canSeeStock:true,canSeeResults:true}));
 expect(links(side).indexOf('/stock')).toBe(links(side).indexOf('/lab/photos')+1);
 expect(side).toContain('น้ำยาและวัสดุ');
 const groups=[...side.matchAll(/nav-group" aria-hidden="true">([^<]+)</g)].map(m=>m[1]);
 expect(groups).toEqual(['งานประจำ','ห้องปฏิบัติการ','ผลตรวจ']);
 expect(links(renderToStaticMarkup(createElement(Navigation,{...base,canSeeLab:true,canSeeStock:false})))).not.toContain('/stock');
 expect(links(renderToStaticMarkup(createElement(Navigation,{...base,canSeeStock:true,mode:'anc'})))).not.toContain('/stock');
});
it('stock.read / stock.write: LAB_STAFF and APP_ADMIN write, the auditor reads, ANC and the clinical approver do not see it (Owner 2026-12-01)',()=>{
 const as=(role:Role):Principal=>({id:'u',roles:[role],unitIds:[],permissions:[]});
 for(const role of ['LAB_STAFF','LAB_CERTIFIER','APP_ADMIN'] as Role[]){expect(authorize(as(role),'stock.read',{},'read')).toBe(true);expect(authorize(as(role),'stock.write',{},'write')).toBe(true);}
 expect(authorize(as('AUDITOR'),'stock.read',{},'read')).toBe(true);expect(authorize(as('AUDITOR'),'stock.write',{},'write')).toBe(false);
 for(const role of ['ANC_NURSE','ANC_SUPERVISOR','CLINICAL_APPROVER','IT_OPERATOR','HISTORICAL_VERIFIER'] as Role[])expect(authorize(as(role),'stock.read',{},'read')).toBe(false);
});
