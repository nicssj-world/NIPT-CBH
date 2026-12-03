/** One-time operator script (Owner 2026-12-03): fills the stock master data (categories Reagent/Consumable, vendor, 17 items) from the Bangkok Genomics
 *  packing lists PKL691202001/002. Master data only: no lots, quantities or locations (stock comes in through the Receiving page).
 *    dry run: nipt-admin ops-run --root <root> --script tools\migration\stock-catalog-20261203.ts -- [--actor <username>]
 *    apply:   nipt-admin ops-run --root <root> --script tools\migration\stock-catalog-20261203.ts -- --apply [--actor <username>]
 *  DRY RUN IS THE DEFAULT (read only, rolled back). Safe to run twice: what exists is left exactly as it is. */
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Queryable} from '../../packages/db/connection';
import type {Staff} from '../../packages/lab/core';
import {importCatalog} from '../../packages/stock/catalog-import';

export async function main(argv:string[],deps:{connect:()=>Promise<{db:Queryable;close:()=>Promise<void>}>;log:(l:string)=>void}){
 const apply=argv.includes('--apply'),i=argv.indexOf('--actor'),username=i<0?'admin':argv[i+1];
 const conn=await deps.connect();
 try{
  const r=(await conn.db.query<{id:string}>("SELECT u.id FROM app_user u WHERE u.username=$1 AND u.enabled AND NOT u.must_change_password AND EXISTS(SELECT 1 FROM role_assignment a WHERE a.user_id=u.id AND a.role='APP_ADMIN' AND a.effective_from<=now() AND (a.expires_at IS NULL OR a.expires_at>now()))",[username])).rows[0];
  if(!r)throw new Error('APP_ADMIN_ACTOR_NOT_AVAILABLE');
  const actor:Staff={id:r.id,roles:['APP_ADMIN'],unitIds:[],permissions:[]};
  await conn.db.query('BEGIN');
  try{const res=await importCatalog(conn.db,actor,{apply});await conn.db.query(apply?'COMMIT':'ROLLBACK');deps.log(JSON.stringify({mode:apply?'APPLY':'DRY_RUN',...res},null,1));return res;}
  catch(e){await conn.db.query('ROLLBACK');throw e;}
 }finally{await conn.close();}
}
const realDeps={connect:async()=>{const {pool}=await import('../../packages/db/connection');const p=pool(),client=await p.connect();return {db:client as unknown as Queryable,close:async()=>{client.release();await p.end();}};},
 log:(l:string)=>{process.stdout.write(l+'\n');}};
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main(process.argv.slice(2),realDeps).catch(e=>{process.stderr.write(String(e instanceof Error?e.message:e)+'\n');process.exit(1);});
