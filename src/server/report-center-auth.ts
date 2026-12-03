import { createHmac } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { appendAudit } from '../../packages/db/audit';
import { withTransaction } from '../../packages/db/connection';
import { assertRuntime, configuredOrigin } from '../../packages/security/runtime';
import { equalToken, throttleLogin, verifyLoginCredentials } from '../../packages/security/session';
import { readJson } from './http';

const normalizedUsername = z.string().max(64).trim().toLowerCase().regex(/^[a-z0-9._-]{3,64}$/);
const uuid = z.uuid().refine(value => value === value.toLowerCase());
const canonicalToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
  .refine(value => Buffer.from(value, 'base64url').toString('base64url') === value);
const lookupInput = z.object({ username: normalizedUsername }).strict();
const verifyInput = z.object({ username: normalizedUsername, password: z.string().min(1).max(128) }).strict();
const statusInput = z.object({ subject: uuid, generation: canonicalToken }).strict();

type Config = { key: string; proxyKey: string; instance: string };
const maxVerifications = 2;
let activeVerifications = 0;
type AccountVersion = { id: string; version: number };

function response(body: object, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

function unavailable(): Response {
  return response({ error: 'AUTH_SERVICE_UNAVAILABLE' }, 503);
}

function requestConfig(): Config | null {
  const key = canonicalToken.safeParse(process.env.NIPT_REPORT_CENTER_AUTH_KEY);
  const instance = uuid.safeParse(process.env.NIPT_REPORT_CENTER_AUTH_INSTANCE);
  const proxyKey = canonicalToken.safeParse(process.env.NIPT_REPORT_CENTER_PROXY_KEY);
  if (!key.success || !instance.success || !proxyKey.success || equalToken(key.data, proxyKey.data)) return null;
  return { key: key.data, instance: instance.data, proxyKey: proxyKey.data };
}

function accountGeneration(config: Config, user: AccountVersion): string {
  return createHmac('sha256', Buffer.from(config.key, 'base64url'))
    .update(`report-center:v1:${config.instance}:${user.id}:${user.version}`).digest('base64url');
}

async function handle<T>(request: NextRequest, schema: z.ZodType<T>, execute: (config: Config, input: T) => Promise<Response>): Promise<Response> {
  const config = requestConfig();
  if (!config) return unavailable();
  const supplied = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  const hop = request.headers.get('x-nipt-report-center-hop') ?? '';
  if (!supplied || !equalToken(supplied, config.key) || !equalToken(hop, config.proxyKey) || request.nextUrl.protocol !== 'https:' || request.headers.has('origin') || request.headers.has('cookie')) {
    return response({ error: 'UNAUTHORIZED_CLIENT' }, 401);
  }
  if (request.nextUrl.search || !/^application\/json(?:\s*;\s*charset=utf-8)?$/.test(request.headers.get('content-type') ?? '')) {
    return response({ error: 'INVALID_REQUEST' }, 400);
  }
  const parsed = schema.safeParse(await readJson(request, 1024).catch(() => null));
  if (!parsed.success) return response({ error: 'INVALID_REQUEST' }, 400);
  try {
    assertRuntime();
    if (configuredOrigin().protocol !== 'https:') return unavailable();
    return await execute(config, parsed.data);
  } catch {
    // Driver and runtime errors can expose configuration or identifiers.
    return unavailable();
  }
}

export function lookupReportCenter(request: NextRequest): Promise<Response> {
  return handle(request, lookupInput, (_config, { username }) => withTransaction(async db => {
    const account = (await db.query<{ id: string; username: string }>('SELECT id,username FROM app_user WHERE username=$1 AND enabled', [username])).rows[0];
    return account ? response({ subject: account.id, username: account.username }) : response({ error: 'IDENTITY_NOT_FOUND' }, 404);
  }));
}

export function verifyReportCenter(request: NextRequest): Promise<Response> {
  return handle(request, verifyInput, async (config, { username, password }) => {
    // Refuse excess work before acquiring a DB connection. There is no verifier wait queue.
    if (activeVerifications >= maxVerifications) return response({ error: 'RATE_LIMITED' }, 429);
    activeVerifications++;
    try {
      const permitted = await withTransaction(async db => {
        const account = (await db.query<{ id: string; healthy: boolean }>(
          `SELECT id, (enabled AND NOT must_change_password AND failed_count = 0 AND locked_until IS NULL) AS healthy
           FROM app_user WHERE username=$1`, [username],
        )).rows[0];
        // Normal sign-ins leave throttle state untouched. Unknown names share one bounded bucket.
        return account?.healthy || throttleLogin(db, `report-center:v1:verify:${account?.id ?? 'unknown'}`);
      });
      if (!permitted) return response({ error: 'RATE_LIMITED' }, 429);
      // The throttle transaction has committed. The credential helper locks and rechecks the account.
      return await withTransaction(async db => {
        const account = await verifyLoginCredentials(db, username, password, 'report-center');
        await appendAudit(db, {
          actorId: account?.id,
          action: account ? 'REPORT_CENTER_AUTH_SUCCESS' : 'REPORT_CENTER_AUTH_DENIED',
          resourceType: 'REPORT_CENTER_AUTH',
          details: { outcome: account ? 'SUCCESS' : 'DENIED' },
        });
        if (!account) return response({ error: 'AUTHENTICATION_FAILED' }, 401);
        return response({ subject: account.id, username: account.username, generation: accountGeneration(config, account) });
      });
    } finally {
      activeVerifications--;
    }
  });
}

export function statusReportCenter(request: NextRequest): Promise<Response> {
  return handle(request, statusInput, (config, { subject, generation }) => withTransaction(async db => {
    const account = (await db.query<AccountVersion>('SELECT id,version FROM app_user WHERE id=$1 AND enabled AND NOT must_change_password', [subject])).rows[0];
    return response({ active: !!account && equalToken(generation, accountGeneration(config, account)) });
  }));
}
