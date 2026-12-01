import {beforeEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
const calls=vi.hoisted(()=>({protect:vi.fn(),workspace:vi.fn(),receive:vi.fn(),query:vi.fn(),audit:vi.fn()}));
vi.mock('../../src/server/http',async original=>({...(await original<typeof import('../../src/server/http')>()),protect:calls.protect}));
vi.mock('../../packages/stock/service',()=>({stockWorkspace:calls.workspace,receiveStock:calls.receive}));
vi.mock('../../packages/db/audit',()=>({appendAudit:calls.audit}));
vi.mock('../../packages/db/connection',()=>({withTransaction:async(body:(db:object)=>Promise<unknown>)=>body({query:calls.query})}));
import {GET} from '../../src/app/api/stock/route';
import {POST} from '../../src/app/api/stock/receive/route';
import {LabError} from '../../packages/lab/core';

const post=(body:unknown)=>POST(new NextRequest('http://127.0.0.1/api/stock/receive',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
beforeEach(()=>{vi.clearAllMocks();calls.protect.mockResolvedValue({id:'actor',roles:['LAB_STAFF']});calls.workspace.mockResolvedValue({items:[]});});

describe('stock API routes',()=>{
 it('the workspace is read in a read-only transaction and never cached',async()=>{
  const r=await GET(new NextRequest('http://127.0.0.1/api/stock?transactions=0'));
  expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toMatch(/no-store/);
  expect(calls.query).toHaveBeenCalledWith(expect.stringMatching(/READ ONLY/i));
  expect(calls.workspace).toHaveBeenCalledWith(expect.anything(),{id:'actor',roles:['LAB_STAFF']},{includeTransactions:false});
 });
 it('a refusal raised by a stock database function is shown in Thai with its code',async()=>{
  calls.receive.mockRejectedValue(new Error('STOCK_LOT_EXPIRY_MISMATCH'));
  const r=await post({itemId:'x'});const d=await r.json();
  expect(r.status).toBe(409);expect(d).toMatchObject({code:'STOCK_LOT_EXPIRY_MISMATCH'});expect(d.error).toMatch(/วันหมดอายุไม่ตรง/);
 });
 it('a permission refusal is 403 and audited as STOCK_DENIED',async()=>{
  calls.receive.mockRejectedValue(new LabError('FORBIDDEN',403));
  const r=await post({});expect(r.status).toBe(403);
  expect(calls.audit).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({action:'STOCK_DENIED',details:{reasonCode:'STOCK_RECEIVE',outcome:'FORBIDDEN'}}));
 });
 it('a successful receipt answers 201',async()=>{
  calls.receive.mockResolvedValue({transactionId:'t'});
  const r=await post({itemId:'x'});expect(r.status).toBe(201);expect(await r.json()).toEqual({transactionId:'t'});
 });
 it('signed-out callers are refused before any stock work',async()=>{
  calls.protect.mockRejectedValue(new Error('UNAUTHENTICATED'));
  const r=await post({});expect(r.status).toBe(401);expect(calls.receive).not.toHaveBeenCalled();
 });
});
