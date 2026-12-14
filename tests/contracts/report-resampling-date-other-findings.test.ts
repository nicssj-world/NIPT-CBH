import {it,expect} from 'vitest';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {task3Fixture,halosWorkbook,approveInterpretation,recordPaperRequest,masters} from '../helpers/task3';
import {previewHalosImport,decideHalosImport} from '../../packages/readygen/halos-import';
import {reportCandidate} from '../../packages/readygen/reports';
import {ancCaseResults} from '../../packages/results/service';

// Owner 2026-12-11:
// - A Re-Sampling (R) round reports the newest collection date; the first collection's date left on the round is not a disagreement.
// - Other chromosomes (e.g. HT8), Disease and CNV are not reported: the T21/T18/T13 result issues normally (ruleset 1.1.0).
// - Sample QC "Pass" with advice "Refund" prints QC PASS.
// The fixture reads the owner master workbook from .local (not in Git); a clean build worktree (deploy gate) skips with a visible reason.
const hasMaster=existsSync(path.resolve('.local/lab-owner-evidence/lab-combined-master.xlsx'));
it.skipIf(!hasMaster)('R round uses the newest collection date; HT8 and Refund do not hold; a normal round with disagreeing dates still holds',async()=>{
 // Case R: S1 fails twice, Re-Sampling by a newer HIS PET collected 2026-10-21 (fixture), batched attempt is R-2.
 const f=await task3Fixture([{ln:'9900099571',hn:'9900099971',pregnancy:'Singleton',sheet:1,priorFailures:true},{ln:'9900099572',hn:'9900099972',pregnancy:'Singleton',sheet:2},{ln:'9900099573',hn:'9900099973',pregnancy:'Singleton',sheet:3}]);
 try{
  const [r,n]=f.cases,deps={store:f.store,templates:masters()};
  expect((await f.db.query<{o:string|null}>('SELECT original_round_id o FROM specimen_lab_number WHERE round_id=$1',[r.roundId])).rows[0].o).not.toBeNull();
  // The first collection's date (2026-10-20) is still recorded on the R round by another source; the normal round gets a wrong date too.
  for(const [c,d] of [[r,'2026-10-20'],[n,'2026-10-18']] as const)
   await f.db.query("INSERT INTO p2_collection_fact(case_id,round_id,source,collection_date,actor_id,reason) VALUES($1,$2,'ANC',$3,$4,'SYNTHETIC_CAPTURE')",[c.caseId,c.roundId,d,f.u.staff.id]);
  const bytes=halosWorkbook({result:[{sample:r.printed,advice:'Refund',other:'HT8'},{sample:n.printed,disease:'SYNTHETIC deletion',cnv:'del(1)(p36)'}],
   sampleinfo:[r,n].map(x=>({id:x.vendorId,fetus:'Singleton',ga:'17,6'}))});
  const imp=await f.run(t=>previewHalosImport(t,f.u.staff,f.store,{name:'Sample analysis data_S990000001_RDATE.xlsx',bytes}));
  await f.run(t=>decideHalosImport(t,f.u.staff,{importId:imp.id,decision:'CONFIRM',expectedRowVersion:imp.rowVersion}));
  const rowOf=(x:string)=>imp.rows.find(w=>w.sheet==='result'&&w.sampleKey===x)!.id;
  await approveInterpretation(f,{interpretationApproved:true,singletonApprovedProduct:'HNZ0011',approvalReference:'SYNTHETIC-CLINICAL-APPROVAL-RDATE'});
  for(const c of [r,n])await recordPaperRequest(f,c,'Want');
  const rc=await f.run(t=>reportCandidate(t,f.u.certifier,deps,{rowId:rowOf(r.printed)}));
  expect(rc.holds).toEqual([]);
  expect(rc.values).toMatchObject({collectDate_cbh:'21-Oct-2026',qc:'PASS',trisomy21_ra:'Low Risk',trisomy18_ra:'Low Risk',trisomy13_ra:'Low Risk'});
  expect(rc.sources.collectionDay).toBe('2026-10-21');
  // The result viewer shows the R round's newest collection date, as the report prints it, whichever source holds it.
  const shown=async(c:typeof r)=>(await f.run(t=>ancCaseResults(t,f.u.certifier,c.caseId))).rounds.find(x=>x.id===c.roundId)!.collectionDate;
  const own=async(c:typeof r)=>(await f.db.query<{d:string}>('SELECT collection_date::text d FROM specimen_round WHERE id=$1',[c.roundId])).rows[0].d;
  expect(await shown(r)).toBe('2026-10-21');
  // Not an R round: the round's own date, never a disagreeing source's.
  expect(await shown(n)).toBe(await own(n));
  expect(await shown(n)).not.toBe('2026-10-18');
  // Not an R round: disagreeing collection dates still hold. Disease/CNV findings themselves do not.
  const nc=await f.run(t=>reportCandidate(t,f.u.certifier,deps,{rowId:rowOf(n.printed)}));
  expect(nc.holds.map(h=>h.code)).toEqual(['COLLECTION_DATE_SOURCES_DISAGREE']);
  // Upgrade path: an active setting approved for ruleset 1.0.0 still reads, but every report holds until 1.1.0 is approved again.
  // Re-saving the old value (as the Settings page sends it) names the installed ruleset.
  const OLD={rulesetVersion:'1.0.0',rulesetSha256:'05c7c43c4e0078004155a14f0d87181153b10684861f80b621a5e5e283e9f3a0'};
  await f.db.query(`WITH cur AS (SELECT r.* FROM setting_active a JOIN settings_revision r ON r.id=a.revision_id WHERE a.setting_key='report_interpretation'),
   ins AS (INSERT INTO settings_revision(setting_key,version,category,risk,value,state,created_by,approved_by,test_passed,reason)
    SELECT setting_key,version+1,category,risk,value||$1::jsonb,'Active',created_by,approved_by,true,'SYNTHETIC_OLD_RULESET' FROM cur RETURNING id)
   UPDATE setting_active SET revision_id=(SELECT id FROM ins) WHERE setting_key='report_interpretation'`,[JSON.stringify(OLD)]);
  const old=await f.run(t=>reportCandidate(t,f.u.certifier,deps,{rowId:rowOf(r.printed)}));
  expect(old.holds.map(h=>h.code)).toEqual(['RULESET_VERSION_MISMATCH']);
  await approveInterpretation(f,{...OLD,interpretationApproved:true,singletonApprovedProduct:'HNZ0011'} as never);
  expect((await f.run(t=>reportCandidate(t,f.u.certifier,deps,{rowId:rowOf(r.printed)}))).holds).toEqual([]);
  // A newer date recorded by another source than the PET's: the viewer and the report both take it.
  await f.db.query("INSERT INTO p2_collection_fact(case_id,round_id,source,collection_date,actor_id,reason) VALUES($1,$2,'LAB_PAPER',$3,$4,'SYNTHETIC_CAPTURE')",[r.caseId,r.roundId,'2026-10-23',f.u.staff.id]);
  expect(await shown(r)).toBe('2026-10-23');
  expect((await f.run(t=>reportCandidate(t,f.u.certifier,deps,{rowId:rowOf(r.printed)}))).sources.collectionDay).toBe('2026-10-23');
 }finally{await f.close();}
},600_000);
