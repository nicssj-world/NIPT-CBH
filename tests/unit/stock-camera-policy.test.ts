import {it,expect} from 'vitest';
import config from '../../next.config';

// Owner 2026-12-01 (stock round S3): only the stock pages may use the camera (manufacturer barcode scanning); everything else keeps it off.
it('allows the camera on /stock pages only, never the microphone or location',async()=>{
 const rules=await config.headers!();
 const policyFor=(path:string)=>{let value:string|undefined;
  for(const r of rules){const re=new RegExp('^'+r.source.replace('/:path*','(/.*)?')+'$');if(re.test(path)){const h=r.headers.find(x=>x.key==='Permissions-Policy');if(h)value=h.value;}}
  return value;};
 expect(policyFor('/stock')).toBe('camera=(self), microphone=(), geolocation=()');
 expect(policyFor('/stock/scan/batch')).toBe('camera=(self), microphone=(), geolocation=()');
 for(const p of ['/','/login','/cases','/lab/photos','/stockroom','/api/stock'])expect(policyFor(p)).toBe('camera=(), microphone=(), geolocation=()');
});
