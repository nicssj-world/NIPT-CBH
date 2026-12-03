/** Build the signed Windows offline package from the clean committed source.
 *    tsx tools/win-installer/build-package.ts --version 1.0.0 [--out <dir>] [--app-only] [--skip-build]
 *        [--extra-migration <file.sql>] [--signing-key <private.pem>] [--min-from <version>] [--test-fault web-exits] [--master-workbook <approved master .xlsx>] [--profile test|production]
 *  The package is a folder: installer/ (operator CLI), payload/release (app + ops + migrations), payload/runtime (Node, PostgreSQL 17 binaries,
 *  Chromium for the PDF renderer; omitted with --app-only for upgrades), manifest.json + manifest.sig (Ed25519 over every file's SHA-256).
 *  Default profile is `test`; `--profile production` builds the hospital package (no test accounts). Nothing is published, pushed or deployed. `--extra-migration` exists for upgrade rehearsals and is recorded in the manifest. */
import {execFileSync} from 'node:child_process';
import {createHash,generateKeyPairSync,createPublicKey,sign} from 'node:crypto';
import {cp,mkdir,readFile,writeFile,readdir,rm,access,lstat} from 'node:fs/promises';
import path from 'node:path';
import {migrationInventory} from '../../deploy/scripts/release-contract.mjs';
import {directoryHashes,INSTALLER_FORMAT,parseVersion} from './lib.mjs';
import {stageFormAssets,FORM_ASSETS} from './form-assets.mjs';
import {verifyBuildStamp,writeBuildStamp,restoreBuildCache,saveBuildCache} from '../release/build-stamp.mjs';

// Wall-clock of every phase, written with --perf-out <file> and echoed on stdout, so the cost of a package is measured, not guessed.
const phases:{phase:string;seconds:number}[]=[];
let phaseStart=Date.now(),phaseName='start';
const phase=(name:string)=>{phases.push({phase:phaseName,seconds:Math.round((Date.now()-phaseStart)/100)/10});phaseName=name;phaseStart=Date.now();};

const arg=(n:string)=>{const i=process.argv.indexOf('--'+n);return i<0?undefined:(process.argv[i+1]&&!process.argv[i+1].startsWith('--')?process.argv[i+1]:'true');};
const git=(...a:string[])=>execFileSync('git',a,{encoding:'utf8'}).trim();
const version=arg('version')??'';parseVersion(version);
// --profile production: no UAT accounts, admin bootstrap at install, no test banner. Test-only inputs are refused for a production package.
const profile=arg('profile')??'test';
if(profile!=='test'&&profile!=='production')throw Error('PROFILE_INVALID');
const production=profile==='production';
// A rehearsal-only production-profile package may carry an extra migration / fault for upgrade rehearsals; install refuses it and upgrade needs --allow-test-fault yes.
const rehearsalOnly=arg('rehearsal-only')==='true';
if(production&&(arg('extra-migration')||arg('test-fault'))&&!(rehearsalOnly&&arg('app-only')==='true'))throw Error('PRODUCTION_PACKAGE_REFUSES_TEST_INPUTS');
if(git('status','--porcelain','--untracked-files=normal'))throw Error('CLEAN_COMMITTED_SOURCE_REQUIRED');
const revision=git('rev-parse','HEAD'),appOnly=arg('app-only')==='true',skipBuild=arg('skip-build')==='true';
// An update package is built on top of one exact installed source. The engine refuses it on any other installed revision, so it can never overwrite a lineage it was not built from.
const requiresInstalledRevision=arg('requires-installed-revision')??null;
if(requiresInstalledRevision!==null&&(!/^[a-f0-9]{40}$/.test(requiresInstalledRevision)||!appOnly))throw Error('REQUIRES_INSTALLED_REVISION_NEEDS_40_HEX_AND_APP_ONLY');
const localRoot=path.resolve('.local/p8-win');
const out=path.resolve(arg('out')??path.join(localRoot,'packages','nipt-cbh-'+version+(appOnly?'-app':'')));
if(!out.startsWith(localRoot+path.sep))throw Error('PACKAGE_MUST_BE_UNDER_LOCAL_P8_WIN');
try{await lstat(out);throw Error('FRESH_PACKAGE_DIRECTORY_REQUIRED');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
const exists=async(p:string)=>{try{await access(p);return true;}catch{return false;}};
const log=(m:string)=>process.stderr.write('[package] '+m+'\n');

// 1. migrations (+ optional test-only extra migration), provenance
const staging=path.join(localRoot,'staging',`${version}-${Date.now()}`);await mkdir(staging,{recursive:true});
const migrationsDir=path.join(staging,'migrations');await cp('db/migrations',migrationsDir,{recursive:true});
const extra=arg('extra-migration');
if(extra){const name=path.basename(extra);if(!/^\d{3}_[a-z0-9_]+\.sql$/.test(name))throw Error('EXTRA_MIGRATION_NAME_INVALID');await cp(extra,path.join(migrationsDir,name));}
const inventory=await migrationInventory(migrationsDir);
const provenance={revision,migrationsSha256:inventory.sha256,migrations:inventory.files};

// 2. build (always from this exact commit unless --skip-build asserts an existing build of it)
phase('next build');
let buildCache:Record<string,unknown>={};
if(!skipBuild){
 // The Turbopack compilation cache may be restored from NIPT_BUILD_CACHE_DIR (keyed by Next, Node, platform and lockfile). It holds compilation work only: BUILD_ID and every output file are produced fresh from this commit.
 const restored=restoreBuildCache(process.cwd(),process.env.NIPT_BUILD_CACHE_DIR);
 log('next build (compilation cache '+(restored.restored?'restored':'cold: '+restored.reason)+')');
 execFileSync(process.platform==='win32'?'npm.cmd':'npm',['run','build'],{stdio:'inherit',shell:process.platform==='win32',env:{...process.env,NEXT_TELEMETRY_DISABLED:'1'}});
 writeBuildStamp(process.cwd(),revision);
 buildCache={restored:restored.restored,saved:saveBuildCache(process.cwd(),process.env.NIPT_BUILD_CACHE_DIR).saved};
}else{
 // --skip-build only reuses a build that PROVES it is this commit with these inputs; a stale .next or BUILD_ID is refused.
 const proof=verifyBuildStamp(process.cwd(),revision);
 if(!proof.ok)throw Error(proof.code+': '+proof.detail);
 log('reusing the verified build (BUILD_ID '+proof.stamp.buildId+')');
}
phase('stage release');
const standalone=path.resolve('.next/standalone');
if(!await exists(path.join(standalone,'server.js')))throw Error('STANDALONE_BUILD_REQUIRED');
if(git('status','--porcelain','--untracked-files=normal')||git('rev-parse','HEAD')!==revision)throw Error('SOURCE_CHANGED_DURING_BUILD');
const buildId=(await readFile('.next/BUILD_ID','utf8')).trim();

// 3. production dependencies for the operations tools (cached by lock hash)
const lockHash=createHash('sha256').update(await readFile('package-lock.json')).digest('hex').slice(0,16);
const modulesCache=path.join(localRoot,'node_modules-'+lockHash);
if(!await exists(path.join(modulesCache,'node_modules','tsx'))){
 log('installing production dependencies (cached afterwards)');
 await rm(modulesCache,{recursive:true,force:true});await mkdir(modulesCache,{recursive:true});
 await cp('package.json',path.join(modulesCache,'package.json'));await cp('package-lock.json',path.join(modulesCache,'package-lock.json'));
 execFileSync(process.platform==='win32'?'npm.cmd':'npm',['ci','--omit=dev','--no-audit','--no-fund'],{cwd:modulesCache,stdio:'inherit',shell:process.platform==='win32'});
}

// 4. stage the release
const release=path.join(out,'payload','release'),app=path.join(release,'app'),ops=path.join(release,'ops');
// External originals are required build inputs, verified against pinned hashes and included in the signed file inventory.
await stageFormAssets(release,{request:arg('anc-request-pdf')??process.env.NIPT_ANC_REQUEST_PDF,consent:arg('anc-consent-pdf')??process.env.NIPT_ANC_CONSENT_PDF});
await mkdir(app,{recursive:true});await mkdir(ops,{recursive:true});
log('staging app');
// Next's standalone output links externalized packages (e.g. argon2) through hashed symlinks; a package must hold real files (creating a symlink needs a privilege on the target).
await cp(standalone,app,{recursive:true,dereference:true,filter:s=>!/^\.local([\\/]|$)/.test(path.relative(standalone,s))});
await cp('.next/static',path.join(app,'.next','static'),{recursive:true});
await cp('public',path.join(app,'public'),{recursive:true});
await mkdir(path.join(app,'tools'),{recursive:true});for(const f of ['runtime-env.mjs','environment-boundary.mjs'])await cp(path.join('tools',f),path.join(app,'tools',f));
await rm(path.join(app,'db','migrations'),{recursive:true,force:true});await mkdir(path.join(app,'db'),{recursive:true});await cp(migrationsDir,path.join(app,'db','migrations'),{recursive:true});
await writeFile(path.join(app,'build-provenance.json'),JSON.stringify(provenance));
const testFault=arg('test-fault');
if(testFault){if(testFault!=='web-exits')throw Error('TEST_FAULT_UNKNOWN');await writeFile(path.join(app,'server.js'),'process.exit(1);');} // rehearsal-only: a release whose web process cannot stay up
log('staging operations tools');
for(const d of ['apps','packages']){await cp(d,path.join(ops,d),{recursive:true});}
await mkdir(path.join(ops,'db'),{recursive:true});await cp(migrationsDir,path.join(ops,'db','migrations'),{recursive:true});
await mkdir(path.join(ops,'deploy'),{recursive:true});await cp('deploy/scripts',path.join(ops,'deploy','scripts'),{recursive:true});
await mkdir(path.join(ops,'tools'),{recursive:true});
for(const f of ['migrate.ts','migration-checksums.ts','configure-operational.ts','runtime-env.mjs','environment-boundary.mjs','run-photos.ts'])await cp(path.join('tools',f),path.join(ops,'tools',f));
// Historical migration operator tools, run from the ops folder with its own Node/tsx: the one-time read-only Genomic-CBH allocator watermark and the offline Dry Run classification.
await mkdir(path.join(ops,'tools','migration'),{recursive:true});for(const f of ['collect-genomic-watermark.ts','lab-gate-report.ts','offline-plan-report.ts','run-production-migration.ts','backlog-relink-20261107.ts','backlog-his-present-20261109.ts','historical-approved-date-20261115.ts','nhso-gravida-from-his-20261123.ts','stock-catalog-20261203.ts'])await cp(path.join('tools','migration',f),path.join(ops,'tools','migration',f));
await mkdir(path.join(ops,'tools','operational'),{recursive:true});await cp('tools/operational/native-excel-bridge.ps1',path.join(ops,'tools','operational','native-excel-bridge.ps1'));
await mkdir(path.join(ops,'tools','task3-uat'),{recursive:true});await cp('tools/task3-uat/signature.ts',path.join(ops,'tools','task3-uat','signature.ts'));
for(const d of ['p8','win-installer'])await cp(path.join('tools',d),path.join(ops,'tools',d),{recursive:true,filter:s=>!/build-package\.ts$/.test(s)});
for(const f of ['package.json','package-lock.json','tsconfig.json'])await cp(f,path.join(ops,f));
await cp(path.join(modulesCache,'node_modules'),path.join(ops,'node_modules'),{recursive:true});
await writeFile(path.join(ops,'build-provenance.json'),JSON.stringify(provenance));
await writeFile(path.join(release,'release.json'),JSON.stringify({version,revision,buildId,formAssets:FORM_ASSETS,migrationsSha256:inventory.sha256,migrationCount:Object.keys(inventory.files).length,migrations:inventory.files,extraTestMigration:extra?path.basename(extra):null,createdAt:git('log','-1','--format=%cI')},null,2)); // commit time, not wall-clock: packaging the same build twice is byte-identical

phase('stage runtime');
// 5. runtime (full packages only)
let runtime:Record<string,string>|undefined;
if(!appOnly){
 log('staging runtime (Node, PostgreSQL binaries, Chromium)');
 const pgHome=process.env.NIPT_PG_HOME??'C:/Program Files/pgsql';
 const rt=path.join(out,'payload','runtime');
 await mkdir(path.join(rt,'node'),{recursive:true});await cp(process.execPath,path.join(rt,'node','node.exe'));
 for(const d of ['bin','lib','share'])await cp(path.join(pgHome,d),path.join(rt,'pg',d),{recursive:true});
 const browsers=JSON.parse(await readFile('node_modules/playwright-core/browsers.json','utf8')).browsers as {name:string;revision:string}[];
 const shell=browsers.find(b=>b.name==='chromium-headless-shell');if(!shell)throw Error('CHROMIUM_HEADLESS_SHELL_REVISION_UNKNOWN');
 const cache=process.env.PLAYWRIGHT_BROWSERS_PATH??path.join(process.env.LOCALAPPDATA??'','ms-playwright'),folder=`chromium_headless_shell-${shell.revision}`;
 if(!await exists(path.join(cache,folder)))throw Error('CHROMIUM_NOT_INSTALLED_ON_BUILD_HOST');
 await cp(path.join(cache,folder),path.join(rt,'browsers',folder),{recursive:true});
 // PowerShell 7 runs the native Excel export (the script needs .NET 5+ APIs); bundling it removes a host prerequisite
 const pwshHome=process.env.NIPT_PWSH_HOME??'C:/Program Files/PowerShell/7';
 if(!await exists(path.join(pwshHome,'pwsh.exe')))throw Error('POWERSHELL7_NOT_INSTALLED_ON_BUILD_HOST');
 await cp(pwshHome,path.join(rt,'pwsh'),{recursive:true});
 runtime={pwsh:execFileSync(path.join(pwshHome,'pwsh.exe'),['-NoLogo','-NoProfile','-Command','$PSVersionTable.PSVersion.ToString()'],{encoding:'utf8'}).trim(),node:process.version,postgres:execFileSync(path.join(pgHome,'bin','postgres.exe'),['--version'],{encoding:'utf8'}).trim(),chromium:folder};
 await writeFile(path.join(rt,'runtime.json'),JSON.stringify(runtime));
}

// 5b. the approved owner master workbook (one-click Setup embeds it so the installation needs nothing else; the hash is checked against the repository manifest)
const masterArg=arg('master-workbook');
if(masterArg){
 const bytes=await readFile(masterArg);
 const expected=(JSON.parse(await readFile('packages/workbook/master-manifest.json','utf8')) as {sha256:string}).sha256;
 if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('MASTER_WORKBOOK_SHA256_MISMATCH');
 await mkdir(path.join(out,'payload','master'),{recursive:true});await writeFile(path.join(out,'payload','master','approved-master.xlsx'),bytes);
}

phase('installer and docs');
// 6. installer + documentation
await mkdir(path.join(out,'installer'),{recursive:true});
for(const f of await readdir('tools/win-installer'))if(/\.(mjs|ps1)$/.test(f))await cp(path.join('tools/win-installer',f),path.join(out,'installer',f));
await mkdir(path.join(out,'docs'),{recursive:true});
for(const f of ['docs/p8/windows-installer.md','docs/p8/windows-installer-runbook.md'])if(await exists(f))await cp(f,path.join(out,'docs',path.basename(f)));

phase('hash and sign');
// 7. sign
let keyFile=arg('signing-key');
if(!keyFile){
 keyFile=path.join(localRoot,'keys','package-signing-private.pem');
 if(!await exists(keyFile)){await mkdir(path.dirname(keyFile),{recursive:true});const k=generateKeyPairSync('ed25519',{privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});await writeFile(keyFile,k.privateKey,{mode:0o600});await writeFile(keyFile.replace('private','public'),k.publicKey);}
}
const privateKey=await readFile(keyFile,'utf8');
const publicFile=keyFile.replace('private','public');
if(!await exists(publicFile))await writeFile(publicFile,createPublicKey(privateKey).export({type:'spki',format:'pem'}));
const files=await directoryHashes(out);
const manifest={format:INSTALLER_FORMAT,version,revision,migrationsSha256:inventory.sha256,testEnvironmentOnly:!production,profile,rehearsalOnly,requiresInstalledRevision,runtimeIncluded:!appOnly,runtime:runtime??null,minFromVersion:arg('min-from')??null,extraTestMigration:extra?path.basename(extra):null,testFault:testFault??null,files};
const raw=Buffer.from(JSON.stringify(manifest));
await writeFile(path.join(out,'manifest.json'),raw);await writeFile(path.join(out,'manifest.sig'),sign(null,raw,privateKey));
await rm(staging,{recursive:true,force:true});
phase('done');
const perf=phases.filter(x=>x.phase!=='start'||x.seconds>0);
const perfOut=arg('perf-out');
if(perfOut)await writeFile(perfOut,JSON.stringify({format:'NIPT_PACKAGE_PERF_V1',version,revision,appOnly,buildCache,totalSeconds:Math.round(perf.reduce((a,b)=>a+b.seconds,0)*10)/10,phases:perf},null,1));
process.stdout.write(JSON.stringify({package:out,version,revision,appOnly,fileCount:Object.keys(files).length,publicKey:publicFile,migrations:Object.keys(inventory.files).length,phases:perf})+'\n');
