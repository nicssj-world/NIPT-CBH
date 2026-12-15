import {it,expect} from 'vitest';
import {parseReport} from '../../packages/results/parser';
const hn=(v:string)=>parseReport(`Lab No. (LN): 26B261020901-1\nHN: ${v}\nPatient Name: Test Person Gestational Age: 12W 3D`).identifiers.hn;
it('reads patient HNs as before and EQA sample numbers with a hyphen in full',()=>{
 for(const v of ['1234567','0012345','1234/69','11NIPT26'])expect(hn(v)).toMatchObject({value:v,method:'ANCHORED'});
 for(const v of ['2654-1','2654-2','GQ-26-01','2654.1'])expect(hn(v)).toMatchObject({value:v,method:'ANCHORED'});
});
it('never returns part of an HN, a dash or a word as the HN',()=>{
 for(const v of ['-','N/A','2654-','2654_1','Patient'])expect(hn(v).value).toBeNull();
});
